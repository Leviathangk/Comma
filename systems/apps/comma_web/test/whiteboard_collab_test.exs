defmodule CommaWeb.WhiteboardCollabTest do
  use SystemsClock.Case, async: false
  use SalixAgent.TestSupport.Settle, scope: ["Elixir.CommaWeb", "Elixir.Comma"]

  import Ecto.Query

  alias Comma.{Accounts, CollaborationGuests, Repo, Whiteboards}

  alias Comma.Data.{
    CollaborationGuestSession,
    TaskCollaborator,
    Workspace,
    WorkspaceMembership
  }

  alias CommaWeb.WhiteboardRealtimeSocket
  alias SalixStore.Ids

  defmodule FakeSalixVfs do
    use Agent

    def start_link(_opts \\ []) do
      Agent.start_link(
        fn -> %{store: %{}, conversations: %{}} end,
        name: __MODULE__
      )
    end

    def put_raw_file(group_id, path, bytes) do
      Agent.update(__MODULE__, fn state ->
        group_files = Map.get(state.store, group_id, %{})
        %{state | store: Map.put(state.store, group_id, Map.put(group_files, path, bytes))}
      end)
    end

    def put_conversation(group_id, conversation_id, attrs) do
      Agent.update(__MODULE__, fn state ->
        group_convs = Map.get(state.conversations, group_id, %{})

        conv =
          Map.merge(
            %{
              "conversation_id" => conversation_id,
              "group_id" => group_id,
              "kind" => "agent_task",
              "status" => "running"
            },
            attrs
          )

        %{
          state
          | conversations:
              Map.put(state.conversations, group_id, Map.put(group_convs, conversation_id, conv))
        }
      end)
    end

    def resolve_workspace_scope(workspace) when is_map(workspace), do: {:ok, workspace}

    def get_group_conversation(workspace, conversation_id) do
      group_id = workspace["default_group_id"]

      Agent.get(__MODULE__, fn state ->
        case get_in(state.conversations, [group_id, conversation_id]) do
          %{} = conv -> {:ok, conv}
          nil -> {:error, :not_found}
        end
      end)
    end

    def read_agent_file(workspace, path, max_bytes) do
      group_id = workspace["default_group_id"]

      Agent.get(__MODULE__, fn state ->
        case get_in(state.store, [group_id, path]) do
          bytes when is_binary(bytes) and byte_size(bytes) <= max_bytes -> {:ok, bytes}
          bytes when is_binary(bytes) -> {:error, :too_large}
          nil -> {:error, :not_found}
        end
      end)
    end

    def agent_file_ref(workspace, path) do
      group_id = workspace["default_group_id"]

      Agent.get(__MODULE__, fn state ->
        case get_in(state.store, [group_id, path]) do
          bytes when is_binary(bytes) ->
            {:ok,
             %{
               agent_id: workspace["default_agent_id"] || "agt_wb_test",
               ref: %{"path" => path, "size" => byte_size(bytes)}
             }}

          nil ->
            {:error, :not_found}
        end
      end)
    end

    def stream_agent_blob(workspace, _agent_id, %{"path" => path}, range) do
      group_id = workspace["default_group_id"]

      Agent.get(__MODULE__, fn state ->
        case get_in(state.store, [group_id, path]) do
          bytes when is_binary(bytes) ->
            slice =
              case range do
                nil -> bytes
                {offset, length} -> binary_part(bytes, offset, length)
              end

            {:ok, [slice], byte_size(slice)}

          nil ->
            {:error, :not_found}
        end
      end)
    end

    def write_agent_file(workspace, path, bytes) do
      group_id = workspace["default_group_id"]

      Agent.update(__MODULE__, fn state ->
        group_files = Map.get(state.store, group_id, %{})
        %{state | store: Map.put(state.store, group_id, Map.put(group_files, path, bytes))}
      end)

      {:ok, %{"path" => path, "size" => byte_size(bytes)}}
    end

    def write_agent_file_conditional(workspace, path, bytes, opts) do
      group_id = workspace["default_group_id"]
      if_match = Keyword.get(opts, :if_match)

      Agent.get_and_update(__MODULE__, fn state ->
        group_files = Map.get(state.store, group_id, %{})
        current = Map.get(group_files, path)

        case if_match do
          "none" ->
            if is_nil(current) do
              next_store = Map.put(state.store, group_id, Map.put(group_files, path, bytes))
              {{:ok, %{"path" => path, "size" => byte_size(bytes)}}, %{state | store: next_store}}
            else
              {{:error, :conflict}, state}
            end

          "*" ->
            next_store = Map.put(state.store, group_id, Map.put(group_files, path, bytes))
            {{:ok, %{"path" => path, "size" => byte_size(bytes)}}, %{state | store: next_store}}

          expected when is_binary(expected) and expected != "" ->
            if is_binary(current) and Whiteboards.revision_for(current) == expected do
              next_store = Map.put(state.store, group_id, Map.put(group_files, path, bytes))
              {{:ok, %{"path" => path, "size" => byte_size(bytes)}}, %{state | store: next_store}}
            else
              {{:error, :conflict}, state}
            end

          _ ->
            {{:error, :precondition_required}, state}
        end
      end)
    end
  end

  defmodule FakeHostedModelPolicy do
    @behaviour SalixAgent.HostedModelPolicy
    def policy(_account_id), do: {:ok, %{"mode" => "unrestricted"}}
  end

  defmodule FakeMediaResolver do
    @behaviour SalixAgent.MediaResolver

    def resolve(_agent_id) do
      {:ok,
       %{
         "image_config" => %{
           "provider" => "openai",
           "model" => "gpt-image-1",
           "credential_scope" => "platform",
           "provider_config" => %{"base_url" => "https://image.example.test"}
         }
       }}
    end
  end

  defmodule FakeGroupContext do
    @behaviour SalixAgent.GroupContext
    def list(_tenant_id), do: []

    def get(_group_id, _tenant_id),
      do: {:ok, %{"billing_owner" => %{"billing_account_id" => "acct_wb"}}}
  end

  defmodule FakeImageOpRunner do
    @png_bytes <<137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, "IHDR", 0, 0, 0, 1, 0, 0, 0, 1, 8,
                 6, 0, 0, 0, 31, 21, 196, 137>>

    def png_bytes, do: @png_bytes

    def generate_image(_prompt, _opts, _identity) do
      {:ok, %{b64: Base.encode64(@png_bytes), mime_type: "image/png"}}
    end
  end

  setup do
    owner = CommaWeb.TestRepoSandbox.start_owner!(:transaction)
    start_supervised!(FakeSalixVfs)

    prev =
      for {app, key} <- [
            {:comma_core, :salix_client},
            {:comma_web, :whiteboard_image_op_runner},
            {:salix_agent, :hosted_model_policy_mod},
            {:salix_agent, :media_resolver},
            {:salix_agent, :group_context_mod}
          ],
          do: {app, key, SystemsRuntime.get_env(app, key)}

    SystemsRuntime.put_env(:comma_core, :salix_client, FakeSalixVfs)
    SystemsRuntime.put_env(:comma_web, :whiteboard_image_op_runner, FakeImageOpRunner)
    SystemsRuntime.put_env(:salix_agent, :hosted_model_policy_mod, FakeHostedModelPolicy)
    SystemsRuntime.put_env(:salix_agent, :media_resolver, FakeMediaResolver)
    SystemsRuntime.put_env(:salix_agent, :group_context_mod, FakeGroupContext)

    on_exit(fn ->
      for {app, key, val} <- prev do
        if is_nil(val),
          do: SystemsRuntime.delete_env(app, key),
          else: SystemsRuntime.put_env(app, key, val)
      end

      CommaWeb.TestRepoSandbox.stop_owner(owner)
    end)

    {host_user, host_session} = user!("Host User")
    {viewer_user, viewer_session} = user!("Viewer User")
    {collab_user, collab_session} = user!("Collab User")
    {_outsider_user, outsider_session} = user!("Outsider User")

    workspace = workspace!(host_user)
    member!(workspace, viewer_user, "viewer")

    task_a = "cnv1_collab_wb_a"
    task_b = "cnv1_collab_wb_b"
    FakeSalixVfs.put_conversation(workspace.salix_group_id, task_a, %{"status" => "running"})
    FakeSalixVfs.put_conversation(workspace.salix_group_id, task_b, %{"status" => "running"})

    collab_row = collaborator!(workspace, host_user, collab_user, task_a)

    {guest_row, guest_session, guest_token} =
      guest!(workspace, host_user, task_a, "guest.wb@example.com", "Guest Alice")

    %{
      workspace: workspace,
      group_id: workspace.salix_group_id,
      task_a: task_a,
      task_b: task_b,
      host_user: host_user,
      host: host_session,
      viewer_user: viewer_user,
      viewer: viewer_session,
      collab_user: collab_user,
      collab: collab_session,
      collab_row: collab_row,
      outsider: outsider_session,
      guest_row: guest_row,
      guest_session: guest_session,
      guest_token: guest_token
    }
  end

  test "durable plane clamps 2030 bad-clock HLCs, blocks zombie nodes via tombstones, prunes >7d tombstones, and broadcasts whiteboard_rev",
       ctx do
    board_id = ctx.task_a
    topic = Whiteboards.pubsub_topic(ctx.group_id, board_id)
    :ok = Phoenix.PubSub.subscribe(SalixWeb.PubSub, topic)

    server_before_ms = SystemsClock.system_time(:millisecond)
    future_2030_ms = 1_893_456_000_000
    expired_deleted_ms = server_before_ms - Whiteboards.tombstone_ttl_ms() - 60_000

    board_v1 =
      sample_board(board_id, %{
        "nodes" => [
          %{
            "id" => "n_future",
            "kind" => "image",
            "x" => 10.0,
            "y" => 20.0,
            "w" => 100.0,
            "h" => 100.0,
            "hlc" => "#{future_2030_ms}:0007:bad_clock_actor",
            "field_hlcs" => %{
              "rect" => "#{future_2030_ms}:0009:bad_clock_actor",
              "title" => "#{server_before_ms - 100}:0001:good_actor"
            },
            "updated_at_ms" => server_before_ms
          },
          %{
            "id" => "n_zombie",
            "kind" => "image",
            "x" => 0.0,
            "y" => 0.0,
            "w" => 50.0,
            "h" => 50.0,
            "hlc" => "#{server_before_ms - 500}:0001:stale_actor",
            "updated_at_ms" => server_before_ms - 500
          },
          %{
            "id" => "n_reborn",
            "kind" => "image",
            "x" => 5.0,
            "y" => 5.0,
            "w" => 50.0,
            "h" => 50.0,
            "hlc" => "#{server_before_ms}:0005:fresh_actor",
            "updated_at_ms" => server_before_ms
          }
        ],
        "tombstones" => %{
          "n_zombie" => %{
            "hlc" => "#{server_before_ms - 100}:0002:deleter",
            "deleted_at_ms" => server_before_ms - 100
          },
          "n_reborn" => %{
            "hlc" => "#{server_before_ms - 1000}:0001:deleter",
            "deleted_at_ms" => server_before_ms - 1000
          },
          "n_expired_tombstone" => %{
            "hlc" => "#{expired_deleted_ms}:0001:old_deleter",
            "deleted_at_ms" => expired_deleted_ms
          }
        }
      })

    res =
      req(ctx.host, :put, "/v1/comma/groups/#{ctx.group_id}/whiteboards/#{board_id}",
        headers: [{"if-match", "none"}, {"x-whiteboard-conn-id", "wbc_origin_1"}],
        json: %{"board" => board_v1}
      )

    server_after_ms = SystemsClock.system_time(:millisecond)

    assert res.status == 200
    saved = res.body["board"]
    rev1 = res.body["revision"]
    assert is_binary(rev1) and byte_size(rev1) == 64

    # Zombie node with node_hlc <= tombstone.hlc was silently discarded; reborn node survived
    node_ids = Enum.map(saved["nodes"], & &1["id"])
    assert "n_future" in node_ids
    assert "n_reborn" in node_ids
    refute "n_zombie" in node_ids

    # Year 2030 clock skew was clamped down to server_now_ms + 5_000
    future_node = Enum.find(saved["nodes"], &(&1["id"] == "n_future"))
    {:ok, {clamped_ms, 7, "bad_clock_actor"}} = Whiteboards.parse_hlc(future_node["hlc"])
    assert clamped_ms >= server_before_ms + Whiteboards.max_clock_skew_ms()
    assert clamped_ms <= server_after_ms + Whiteboards.max_clock_skew_ms()
    assert clamped_ms < future_2030_ms

    {:ok, {rect_clamped_ms, 9, "bad_clock_actor"}} =
      Whiteboards.parse_hlc(future_node["field_hlcs"]["rect"])

    assert rect_clamped_ms == clamped_ms

    # Expired (>7 days) tombstone was auto-pruned; active tombstones kept
    assert Map.has_key?(saved["tombstones"], "n_zombie")
    assert Map.has_key?(saved["tombstones"], "n_reborn")
    refute Map.has_key?(saved["tombstones"], "n_expired_tombstone")

    # Post-commit PubSub broadcast received
    assert_received {:whiteboard_rev,
                     %{
                       board_id: ^board_id,
                       prev_revision: "none",
                       revision: ^rev1,
                       actor_id: actor_id,
                       conn_id: "wbc_origin_1"
                     }}

    assert actor_id == ctx.host_user["id"]
  end

  test "collaborator whiteboard routes enforce strict task_id pinning, cross-task 404, closed 404/403, removed 404, and CAS",
       ctx do
    collab_url_a = "/v1/comma/collaborations/#{ctx.group_id}/#{ctx.task_a}/whiteboard"
    collab_url_b = "/v1/comma/collaborations/#{ctx.group_id}/#{ctx.task_b}/whiteboard"
    group_url_a = "/v1/comma/groups/#{ctx.group_id}/whiteboards/#{ctx.task_a}"

    # Collaborator CANNOT hit group-wide whiteboard endpoints (strictly 404)
    assert req(ctx.collab, :get, group_url_a).status == 404

    assert req(ctx.collab, :put, group_url_a,
             headers: [{"if-match", "none"}],
             json: %{"board" => sample_board(ctx.task_a)}
           ).status == 404

    # Collaborator CANNOT access another task_b in the same host group (cross-task 404)
    assert req(ctx.collab, :get, collab_url_b).status == 404

    assert req(ctx.collab, :put, collab_url_b,
             headers: [{"if-match", "none"}],
             json: %{"board" => sample_board(ctx.task_b)}
           ).status == 404

    assert req(ctx.collab, :post, "#{collab_url_b}/realtime-ticket").status == 404

    # Missing If-Match -> 428
    assert req(ctx.collab, :put, collab_url_a, json: %{"board" => sample_board(ctx.task_a)}).status ==
             428

    # Valid PUT with If-Match: "none" -> 200 + ETag (with a board-referenced upload node)
    upload_name = "ABCDEFGHIJKLMNOPQRSTUV-photo.png"
    upload_path = "/uploads/" <> upload_name
    secret_upload_name = "ZZZZZZZZZZZZZZZZZZZZZZ-secret.png"
    secret_upload_path = "/uploads/" <> secret_upload_name
    FakeSalixVfs.put_raw_file(ctx.group_id, upload_path, FakeImageOpRunner.png_bytes())
    FakeSalixVfs.put_raw_file(ctx.group_id, secret_upload_path, FakeImageOpRunner.png_bytes())

    board_with_upload =
      sample_board(ctx.task_a, %{
        "nodes" => [
          %{
            "id" => "n_01",
            "kind" => "image",
            "x" => 10.0,
            "y" => 20.0,
            "w" => 100.0,
            "h" => 100.0,
            "asset" => %{"file_path" => upload_path}
          }
        ]
      })

    put_res =
      req(ctx.collab, :put, collab_url_a,
        headers: [{"if-match", "none"}],
        json: %{"board" => board_with_upload}
      )

    assert put_res.status == 200
    rev = put_res.body["revision"]
    assert header(put_res, "etag") == ~s("#{rev}")

    # GET returns board + ETag
    get_res = req(ctx.collab, :get, collab_url_a)
    assert get_res.status == 200
    assert get_res.body["revision"] == rev
    assert header(get_res, "etag") == ~s("#{rev}")

    # Stale If-Match -> 412 with current revision & board
    stale_res =
      req(ctx.collab, :put, collab_url_a,
        headers: [{"if-match", String.duplicate("0", 64)}],
        json: %{"board" => sample_board(ctx.task_a, %{"title" => "Stale"})}
      )

    assert stale_res.status == 412
    assert stale_res.body["revision"] == rev

    # Realtime ticket for collaborator -> 200, can_write: true, and collaboration avatar_url (not /me/avatar/)
    Repo.insert!(%Comma.Accounts.UserAvatar{
      id: "avt_collab_1",
      user_id: ctx.collab_user["id"],
      object_key: "avatars/avt_collab_1.png",
      content_type: "image/png",
      byte_size: 64,
      status: "active"
    })

    from(u in Comma.Accounts.User, where: u.id == ^ctx.collab_user["id"])
    |> Repo.update_all(set: [avatar_id: "avt_collab_1"])

    ticket_res = req(ctx.collab, :post, "#{collab_url_a}/realtime-ticket")
    assert ticket_res.status == 200
    assert is_binary(ticket_res.body["ticket"])
    assert ticket_res.body["actor"]["can_write"] == true
    assert ticket_res.body["actor"]["role"] == "collaborator"
    assert ticket_res.body["actor"]["is_guest"] == false

    assert ticket_res.body["actor"]["avatar_url"] ==
             "/v1/comma/collaborations/#{ctx.group_id}/#{ctx.task_a}/members/#{ctx.collab_user["id"]}/avatar/avt_collab_1"

    # Unreferenced upload in host group is strictly blocked (404) on image-ops, video-export, and whiteboard/uploads/:name
    assert req(ctx.collab, :post, "#{collab_url_a}/image-ops",
             json: %{
               "client_request_id" => "req_unref_1",
               "action" => "remove_bg",
               "source_node_id" => "n_01",
               "source_file_path" => secret_upload_path
             }
           ).status == 404

    assert req(ctx.collab, :post, "#{collab_url_a}/video-export",
             json: %{
               "source_file_path" => "/uploads/ZZZZZZZZZZZZZZZZZZZZZZ-secret.mp4",
               "trim_start_ms" => 0,
               "trim_end_ms" => 1000
             }
           ).status == 404

    assert req(ctx.collab, :get, "#{collab_url_a}/uploads/#{secret_upload_name}").status == 404

    # Referenced upload is readable via whitelisted collaborator whiteboard/uploads/:name route
    media_res = req(ctx.collab, :get, "#{collab_url_a}/uploads/#{upload_name}")
    assert media_res.status == 200
    assert header(media_res, "cache-control") == "private, no-store"
    assert media_res.body == FakeImageOpRunner.png_bytes()

    # Collaborator image-ops pinned to task_a: mismatched task_conversation_id -> 404
    assert req(ctx.collab, :post, "#{collab_url_a}/image-ops",
             json: %{
               "client_request_id" => "req_cross_1",
               "task_conversation_id" => ctx.task_b,
               "action" => "remove_bg",
               "source_node_id" => "n_01",
               "source_file_path" => upload_path
             }
           ).status == 404

    ok_img =
      req(ctx.collab, :post, "#{collab_url_a}/image-ops",
        json: %{
          "client_request_id" => "req_ok_1",
          "action" => "remove_bg",
          "source_node_id" => "n_01",
          "source_file_path" => upload_path
        }
      )

    assert ok_img.status == 200
    assert ok_img.body["task_conversation_id"] == ctx.task_a

    # Collaborator video-export with mismatched task_conversation_id -> 404
    assert req(ctx.collab, :post, "#{collab_url_a}/video-export",
             json: %{
               "task_conversation_id" => ctx.task_b,
               "source_file_path" => "/uploads/ABCDEFGHIJKLMNOPQRSTUV-clip.mp4",
               "trim_start_ms" => 0,
               "trim_end_ms" => 1000
             }
           ).status == 404

    # Closed task -> GET/PUT/realtime-ticket/video-export return 404, image-ops returns 403
    FakeSalixVfs.put_conversation(ctx.group_id, ctx.task_a, %{"status" => "cancelled"})
    assert req(ctx.collab, :get, collab_url_a).status == 404

    assert req(ctx.collab, :put, collab_url_a,
             headers: [{"if-match", rev}],
             json: %{"board" => sample_board(ctx.task_a)}
           ).status == 404

    assert req(ctx.collab, :post, "#{collab_url_a}/realtime-ticket").status == 404

    assert req(ctx.collab, :post, "#{collab_url_a}/image-ops",
             json: %{
               "client_request_id" => "req_closed_1",
               "action" => "remove_bg",
               "source_node_id" => "n_01",
               "source_file_path" => upload_path
             }
           ).status == 403

    # Re-open task, then remove collaborator -> uniform 404
    FakeSalixVfs.put_conversation(ctx.group_id, ctx.task_a, %{"status" => "running"})

    from(c in TaskCollaborator, where: c.id == ^ctx.collab_row.id)
    |> Repo.update_all(set: [status: "removed"])

    assert req(ctx.collab, :get, collab_url_a).status == 404
    assert req(ctx.collab, :post, "#{collab_url_a}/realtime-ticket").status == 404
  end

  test "external email guest whiteboard routes enforce CORS (PUT/If-Match/ETag), CAS, closed 404, and expired/revoked 401",
       ctx do
    wb_url = "/v1/comma/public/collaborations/task/whiteboard"
    ticket_url = "#{wb_url}/realtime-ticket"

    # CORS preflight allows PUT & If-Match and exposes ETag
    preflight = public_req(:options, wb_url)
    assert preflight.status == 204
    assert header(preflight, "access-control-allow-methods") =~ "PUT"
    assert header(preflight, "access-control-allow-headers") =~ "if-match"
    assert header(preflight, "access-control-expose-headers") =~ "etag"

    # Unauthenticated -> 401
    assert public_req(:get, wb_url).status == 401

    # Missing If-Match -> 428
    assert guest_req(ctx.guest_token, :put, wb_url, json: %{"board" => sample_board(ctx.task_a)}).status ==
             428

    # PUT with If-Match: "none" -> 200 with ETag & exposed header (including referenced upload)
    upload_name = "BBBBBBBBBBBBBBBBBBBBBB-photo.png"
    upload_path = "/uploads/" <> upload_name
    secret_upload_name = "YYYYYYYYYYYYYYYYYYYYYY-secret.png"
    FakeSalixVfs.put_raw_file(ctx.group_id, upload_path, FakeImageOpRunner.png_bytes())

    FakeSalixVfs.put_raw_file(
      ctx.group_id,
      "/uploads/" <> secret_upload_name,
      FakeImageOpRunner.png_bytes()
    )

    guest_board =
      sample_board(ctx.task_a, %{
        "nodes" => [
          %{
            "id" => "n_guest_1",
            "kind" => "image",
            "x" => 0.0,
            "y" => 0.0,
            "w" => 64.0,
            "h" => 64.0,
            "asset" => %{"file_path" => upload_path}
          }
        ]
      })

    put_res =
      guest_req(ctx.guest_token, :put, wb_url,
        headers: [{"if-match", "none"}],
        json: %{"board" => guest_board}
      )

    assert put_res.status == 200
    rev = put_res.body["revision"]
    assert header(put_res, "etag") == ~s("#{rev}")
    assert header(put_res, "access-control-expose-headers") =~ "etag"

    # Guest whitelisted whiteboard upload route: unreferenced -> 404, referenced -> 200 & Range 206 via query token
    assert public_req(:get, "#{wb_url}/uploads/#{secret_upload_name}?token=#{ctx.guest_token}").status ==
             404

    guest_media = public_req(:get, "#{wb_url}/uploads/#{upload_name}?token=#{ctx.guest_token}")
    assert guest_media.status == 200
    assert guest_media.body == FakeImageOpRunner.png_bytes()

    guest_range =
      public_req(:get, "#{wb_url}/uploads/#{upload_name}?token=#{ctx.guest_token}",
        headers: [{"range", "bytes=0-7"}]
      )

    assert guest_range.status == 206
    assert guest_range.body == binary_part(FakeImageOpRunner.png_bytes(), 0, 8)

    # GET returns the board pinned to guest's task_a
    get_res = guest_req(ctx.guest_token, :get, wb_url)
    assert get_res.status == 200
    assert get_res.body["board"]["id"] == ctx.task_a
    assert header(get_res, "etag") == ~s("#{rev}")

    # Stale If-Match -> 412
    assert guest_req(ctx.guest_token, :put, wb_url,
             headers: [{"if-match", String.duplicate("a", 64)}],
             json: %{"board" => sample_board(ctx.task_a)}
           ).status == 412

    # Guest realtime ticket -> 200 with is_guest: true, can_write: true
    t_res = guest_req(ctx.guest_token, :post, ticket_url)
    assert t_res.status == 200
    assert t_res.body["actor"]["is_guest"] == true
    assert t_res.body["actor"]["can_write"] == true
    assert t_res.body["actor"]["display_name"] == "Guest Alice"

    # Closed task -> 404
    FakeSalixVfs.put_conversation(ctx.group_id, ctx.task_a, %{"status" => "archived"})
    assert guest_req(ctx.guest_token, :get, wb_url).status == 404
    assert guest_req(ctx.guest_token, :post, ticket_url).status == 404

    # Re-open task, expire guest session -> 401
    FakeSalixVfs.put_conversation(ctx.group_id, ctx.task_a, %{"status" => "running"})
    past = DateTime.add(SystemsClock.utc_now(), -60, :second)

    from(s in CollaborationGuestSession, where: s.id == ^ctx.guest_session.id)
    |> Repo.update_all(set: [expires_at: past])

    assert guest_req(ctx.guest_token, :get, wb_url).status == 401

    assert guest_req(ctx.guest_token, :put, wb_url, headers: [{"if-match", rev}], json: %{}).status ==
             401

    assert guest_req(ctx.guest_token, :post, ticket_url).status == 401
  end

  test "realtime WebSocket enforces read-only viewer can_write: false, 4KiB frame bound, token bucket, PubSub rev, instant 4004, silence 4008, and lifetime 4010",
       ctx do
    board_id = ctx.task_a
    ticket_url = "/v1/comma/groups/#{ctx.group_id}/whiteboards/#{board_id}/realtime-ticket"

    # Non-WS upgrade -> 426; bad ticket -> 401
    assert public_req(:get, "/v1/comma/whiteboard-realtime?ticket=bad").status == 426

    assert public_req(:get, "/v1/comma/whiteboard-realtime?ticket=bad",
             headers: [{"upgrade", "websocket"}]
           ).status == 401

    # Outsider cannot mint ticket -> 404
    assert req(ctx.outsider, :post, ticket_url).status == 404

    # Viewer gets can_write: false
    viewer_ticket_res = req(ctx.viewer, :post, ticket_url)
    assert viewer_ticket_res.status == 200
    assert viewer_ticket_res.body["actor"]["can_write"] == false
    viewer_ticket = viewer_ticket_res.body["ticket"]

    # Ticket is single-use
    {:ok, viewer_init} = WhiteboardRealtimeSocket.redeem_ticket(viewer_ticket)
    assert {:error, :invalid_ticket} = WhiteboardRealtimeSocket.redeem_ticket(viewer_ticket)

    # Owner gets can_write: true
    owner_ticket_res = req(ctx.host, :post, ticket_url)
    assert owner_ticket_res.status == 200
    assert owner_ticket_res.body["actor"]["can_write"] == true
    {:ok, owner_init} = WhiteboardRealtimeSocket.redeem_ticket(owner_ticket_res.body["ticket"])

    # Init owner socket -> subscribes self() to PubSub topic, returns hello + broadcasts join
    assert {:push, {:text, hello_json}, owner_state} = WhiteboardRealtimeSocket.init(owner_init)
    hello = Jason.decode!(hello_json)
    assert hello["t"] == "hello"
    assert hello["conn_id"] == owner_init.conn_id
    assert is_integer(hello["server_now_ms"])
    assert is_list(hello["peers"])

    owner_conn_id = owner_init.conn_id
    assert_received {:wb_peer_join, ^owner_conn_id, %{"conn_id" => ^owner_conn_id}}

    # Color assignment: same user (multi-tab) reuses active color; colliding distinct user advances to next unused slot
    owner_color = owner_init.actor["color_index"]

    assert WhiteboardRealtimeSocket.assign_color_index(
             ctx.group_id,
             board_id,
             ctx.host_user["id"]
           ) == owner_color

    colliding_user_id =
      Enum.find_value(1..200, fn i ->
        candidate = "usr_collide_#{i}"
        if WhiteboardRealtimeSocket.color_index(candidate) == owner_color, do: candidate
      end)

    assert is_binary(colliding_user_id)

    assert WhiteboardRealtimeSocket.assign_color_index(ctx.group_id, board_id, colliding_user_id) ==
             rem(owner_color + 1, 8)

    # Ping -> Pong
    assert {:push, {:text, pong_json}, owner_state} =
             WhiteboardRealtimeSocket.handle_in({~s({"t":"ping"}), opcode: :text}, owner_state)

    assert %{"t" => "pong", "server_now_ms" => _} = Jason.decode!(pong_json)

    # Owner can send cursor and live frames
    assert {:ok, owner_state} =
             WhiteboardRealtimeSocket.handle_in(
               {Jason.encode!(%{"t" => "cursor", "x" => 12.5, "y" => 34.0, "seq" => 1}),
                opcode: :text},
               owner_state
             )

    assert_received {:wb_cursor, ^owner_conn_id, %{"x" => 12.5, "y" => 34.0, "seq" => 1}}

    assert {:ok, owner_state} =
             WhiteboardRealtimeSocket.handle_in(
               {Jason.encode!(%{
                  "t" => "live",
                  "ops" => [%{"id" => "n1", "x" => 100, "y" => 200, "w" => 300, "h" => 150}]
                }), opcode: :text},
               owner_state
             )

    assert_received {:wb_live, ^owner_conn_id, [%{"id" => "n1", "x" => 100}]}

    # Frame > 4096 bytes rejected with 1009
    oversized = String.duplicate("x", WhiteboardRealtimeSocket.max_frame_bytes() + 1)

    assert {:stop, :normal, {1009, "message_too_big"}, _} =
             WhiteboardRealtimeSocket.handle_in({oversized, opcode: :text}, owner_state)

    # Token bucket: exhaust remaining burst (60 - 2 already used = 58), 59th silently dropped without disconnecting
    cursor_frame = {Jason.encode!(%{"t" => "cursor", "x" => 1, "y" => 2}), opcode: :text}

    exhausted_state =
      Enum.reduce(1..58, owner_state, fn _, st ->
        assert {:ok, next_st} = WhiteboardRealtimeSocket.handle_in(cursor_frame, st)
        assert_received {:wb_cursor, ^owner_conn_id, _}
        next_st
      end)

    assert {:ok, dropped_state} =
             WhiteboardRealtimeSocket.handle_in(cursor_frame, exhausted_state)

    refute_received {:wb_cursor, ^owner_conn_id, _}
    assert dropped_state.tokens < 1.0

    # Advance virtual clock 1s -> refills 40 tokens, cursor passes again
    SystemsClock.advance(1_000)

    assert {:ok, refilled_state} =
             WhiteboardRealtimeSocket.handle_in(cursor_frame, dropped_state)

    assert_received {:wb_cursor, ^owner_conn_id, _}

    # PubSub whiteboard_rev forwarded as "rev" frame
    assert {:push, {:text, rev_json}, refilled_state} =
             WhiteboardRealtimeSocket.handle_info(
               {:whiteboard_rev,
                %{
                  board_id: board_id,
                  prev_revision: "none",
                  revision: "abc123",
                  actor_id: ctx.host_user["id"],
                  conn_id: "wbc_other"
                }},
               refilled_state
             )

    assert %{"t" => "rev", "prev_rev" => "none", "rev" => "abc123"} = Jason.decode!(rev_json)

    # 3m silence -> 4008
    SystemsClock.advance(181_000)

    assert {:stop, :normal, {4008, "silent"}, _} =
             WhiteboardRealtimeSocket.handle_info(:check, refilled_state)

    # 1h lifetime -> 4010
    assert {:stop, :normal, {4010, "renew"}, _} =
             WhiteboardRealtimeSocket.handle_info(:lifetime, refilled_state)

    # Terminate broadcasts leave
    assert :ok = WhiteboardRealtimeSocket.terminate(:normal, refilled_state)
    assert_received {:wb_peer_leave, ^owner_conn_id}

    # Viewer socket: cursor allowed, live silently dropped (can_write: false)
    assert {:push, {:text, _}, viewer_state} = WhiteboardRealtimeSocket.init(viewer_init)
    viewer_conn_id = viewer_init.conn_id
    assert_received {:wb_peer_join, ^viewer_conn_id, _}

    assert {:ok, viewer_state} =
             WhiteboardRealtimeSocket.handle_in(
               {Jason.encode!(%{"t" => "live", "ops" => [%{"id" => "n1", "x" => 999}]}),
                opcode: :text},
               viewer_state
             )

    refute_received {:wb_live, ^viewer_conn_id, _}

    assert {:ok, viewer_state} =
             WhiteboardRealtimeSocket.handle_in(
               {Jason.encode!(%{"t" => "cursor", "x" => 5, "y" => 6}), opcode: :text},
               viewer_state
             )

    assert_received {:wb_cursor, ^viewer_conn_id, %{"x" => 5, "y" => 6}}
    assert :ok = WhiteboardRealtimeSocket.terminate(:normal, viewer_state)

    # Group member downgraded from writable "member" to read-only "viewer" -> :check kicks with 4004
    {writer_user, writer_session} = user!("Downgraded Writer")
    member!(ctx.workspace, writer_user, "member")
    writer_t = req(writer_session, :post, ticket_url)
    assert writer_t.status == 200
    assert writer_t.body["actor"]["can_write"] == true
    {:ok, writer_init} = WhiteboardRealtimeSocket.redeem_ticket(writer_t.body["ticket"])
    {:push, _, writer_state} = WhiteboardRealtimeSocket.init(writer_init)

    assert {:ok, _} = WhiteboardRealtimeSocket.handle_info(:check, writer_state)

    from(m in WorkspaceMembership,
      where: m.workspace_id == ^ctx.workspace.id and m.user_id == ^writer_user["id"]
    )
    |> Repo.update_all(set: [role: "viewer"])

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(:check, writer_state)

    assert :ok = WhiteboardRealtimeSocket.terminate(:normal, writer_state)

    # Collaborator instant revocation, closed task, & removed 60s check -> 4004
    collab_t =
      req(
        ctx.collab,
        :post,
        "/v1/comma/collaborations/#{ctx.group_id}/#{board_id}/whiteboard/realtime-ticket"
      )

    {:ok, collab_init} = WhiteboardRealtimeSocket.redeem_ticket(collab_t.body["ticket"])
    {:push, _, collab_state} = WhiteboardRealtimeSocket.init(collab_init)

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(
               {:collaboration_revoked,
                %{user_id: ctx.collab_user["id"], collaborator_id: ctx.collab_row.id}},
               collab_state
             )

    # Task closed -> collaborator :check returns 4004
    FakeSalixVfs.put_conversation(ctx.group_id, board_id, %{"status" => "archived"})

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(:check, collab_state)

    FakeSalixVfs.put_conversation(ctx.group_id, board_id, %{"status" => "running"})

    from(c in TaskCollaborator, where: c.id == ^ctx.collab_row.id)
    |> Repo.update_all(set: [status: "removed"])

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(:check, collab_state)

    assert :ok = WhiteboardRealtimeSocket.terminate(:normal, collab_state)

    # Guest instant revocation (:guest_revoked), closed task, & expired 60s check -> 4004
    guest_t =
      guest_req(
        ctx.guest_token,
        :post,
        "/v1/comma/public/collaborations/task/whiteboard/realtime-ticket"
      )

    {:ok, guest_init} = WhiteboardRealtimeSocket.redeem_ticket(guest_t.body["ticket"])
    {:push, _, guest_state} = WhiteboardRealtimeSocket.init(guest_init)

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(:guest_revoked, guest_state)

    # Task closed -> guest :check returns 4004
    FakeSalixVfs.put_conversation(ctx.group_id, board_id, %{"status" => "cancelled"})

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(:check, guest_state)

    FakeSalixVfs.put_conversation(ctx.group_id, board_id, %{"status" => "running"})

    CollaborationGuests.revoke_sessions(ctx.guest_row.id)

    assert {:stop, :normal, {4004, "access_revoked"}, _} =
             WhiteboardRealtimeSocket.handle_info(:check, guest_state)

    assert :ok = WhiteboardRealtimeSocket.terminate(:normal, guest_state)
  end

  # --- Helpers

  defp sample_board(id, overrides \\ %{}) do
    Map.merge(
      %{
        "schema_version" => 1,
        "id" => id,
        "title" => "Collab Board",
        "conversation_id" => id,
        "created_at_ms" => 1_798_218_202_000,
        "updated_at_ms" => 1_798_218_202_000,
        "camera" => %{"x" => 0.0, "y" => 0.0, "zoom" => 1.0},
        "nodes" => []
      },
      overrides
    )
  end

  defp user!(name) do
    n = SystemsRuntime.Proc.unique_integer([:positive])

    {:ok, user} =
      Accounts.create_user(%{
        "email" => "wb-collab-#{n}@example.test",
        "name" => name
      })

    {:ok, session} =
      Accounts.create_session(user["id"], client_kind: "web", client_platform: "macos")

    {user, session}
  end

  defp workspace!(owner) do
    tenant_id = Ids.new_tenant_id()
    group_id = Ids.new_group_id(tenant_id)
    id = "wsp_wb_collab_" <> Integer.to_string(SystemsRuntime.Proc.unique_integer([:positive]))

    ws =
      Repo.insert!(%Workspace{
        id: id,
        owner_user_id: owner["id"],
        billing_owner_id: "wb-collab-test",
        kind: "standard",
        name: "Whiteboard Collab Workspace",
        status: "active",
        salix_tenant_id: tenant_id,
        salix_group_id: group_id,
        group_generation: "wb-collab-test",
        salix_router_agent_id: Ids.new_agent_id(group_id),
        salix_worker_agent_id: Ids.new_agent_id(group_id)
      })

    member!(ws, owner, "owner")
    ws
  end

  defp member!(workspace, user, role) do
    Repo.insert!(%WorkspaceMembership{
      workspace_id: workspace.id,
      user_id: user["id"],
      role: role,
      status: "active"
    })
  end

  defp collaborator!(workspace, host_user, collab_user, task_id) do
    now = SystemsClock.utc_now()

    Repo.insert!(%TaskCollaborator{
      id: "tcb_wb_" <> Integer.to_string(SystemsRuntime.Proc.unique_integer([:positive])),
      workspace_id: workspace.id,
      group_id: workspace.salix_group_id,
      conversation_id: task_id,
      title: "Shared Design Task",
      host_user_id: host_user["id"],
      user_id: collab_user["id"],
      status: "active",
      open_membership: true,
      decided_at: now,
      inserted_at: now,
      updated_at: now
    })
  end

  defp guest!(workspace, host_user, task_id, email, guest_name) do
    now = SystemsClock.utc_now()
    n = SystemsRuntime.Proc.unique_integer([:positive])

    row =
      Repo.insert!(%TaskCollaborator{
        id: "tcb_guest_wb_#{n}",
        workspace_id: workspace.id,
        group_id: workspace.salix_group_id,
        conversation_id: task_id,
        title: "Shared Design Task",
        host_user_id: host_user["id"],
        user_id: nil,
        invited_email: email,
        guest_name: guest_name,
        status: "active",
        open_membership: true,
        decided_at: now,
        inserted_at: now,
        updated_at: now
      })

    raw_token = "cgs_" <> Base.url_encode64(SystemsRuntime.Proc.random_bytes(24), padding: false)
    token_hash = :crypto.hash(:sha256, raw_token) |> Base.encode16(case: :lower)

    session =
      Repo.insert!(%CollaborationGuestSession{
        id: "cgs_wb_#{n}",
        collaborator_id: row.id,
        workspace_id: workspace.id,
        group_id: workspace.salix_group_id,
        conversation_id: task_id,
        email: email,
        token_hash: token_hash,
        expires_at: DateTime.add(now, 86_400, :second),
        last_used_at: now,
        inserted_at: now,
        updated_at: now
      })

    {row, session, raw_token}
  end

  defp req(session, method, path, opts \\ []) do
    headers = [{"authorization", "Bearer #{session["token"]}"} | Keyword.get(opts, :headers, [])]

    CommaWeb.TestSupport.RouterClient.request!(
      method,
      path,
      Keyword.merge([retry: false], Keyword.put(opts, :headers, headers))
    )
  end

  defp guest_req(token, method, path, opts \\ []) do
    headers = [{"authorization", "Bearer #{token}"} | Keyword.get(opts, :headers, [])]

    CommaWeb.TestSupport.RouterClient.request!(
      method,
      path,
      Keyword.merge([retry: false], Keyword.put(opts, :headers, headers))
    )
  end

  defp public_req(method, path, opts \\ []) do
    CommaWeb.TestSupport.RouterClient.request!(
      method,
      path,
      Keyword.merge([retry: false], opts)
    )
  end

  defp header(res, name) do
    res.headers
    |> Map.get(name)
    |> List.wrap()
    |> List.first()
  end
end
