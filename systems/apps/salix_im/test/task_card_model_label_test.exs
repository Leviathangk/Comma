defmodule SalixIM.TaskCardModelLabelTest do
  use SystemsClock.Case, async: false

  alias SalixIM.{
    AgentModelLabel,
    ConversationServer,
    Conversations,
    Provider.LarkSuite.Region,
    Provider.LarkSuite.TaskCard,
    ProviderConversationInput,
    SlackTaskCard,
    TaskCardProjection
  }

  defmodule FakeCmftModelLabel do
    def resolve_worker_model_label(conversation, agent) do
      case SystemsRuntime.get_env(:salix_im, :test_cmft_model_label_fn) do
        fun when is_function(fun, 2) -> fun.(conversation, agent)
        _ -> :passthrough
      end
    end

    def resolve_reported_worker_model_label(group_id, conversation_id, primary_pid) do
      case SystemsRuntime.get_env(:salix_im, :test_cmft_reported_model_label_fn) do
        fun when is_function(fun, 3) -> fun.(group_id, conversation_id, primary_pid)
        _ -> :passthrough
      end
    end
  end

  setup do
    prev_mod = SystemsRuntime.get_env(:salix_im, :cmft_model_label_mod)
    prev_fn = SystemsRuntime.get_env(:salix_im, :test_cmft_model_label_fn)
    prev_reported_fn = SystemsRuntime.get_env(:salix_im, :test_cmft_reported_model_label_fn)

    on_exit(fn ->
      restore_env(:salix_im, :cmft_model_label_mod, prev_mod)
      restore_env(:salix_im, :test_cmft_model_label_fn, prev_fn)
      restore_env(:salix_im, :test_cmft_reported_model_label_fn, prev_reported_fn)
    end)

    :ok
  end

  defp restore_env(app, key, nil), do: SystemsRuntime.delete_env(app, key)
  defp restore_env(app, key, val), do: SystemsRuntime.put_env(app, key, val)

  defp create_group_agents! do
    {:ok, %{"tenant_id" => tenant_id}} =
      Salix.Control.Tenants.create(%{"name" => "ModelLabelOrg"})

    {:ok, %{"group_id" => group_id}} =
      Salix.Control.Groups.create(%{"name" => "ModelLabelGroup"}, tenant_id)

    {:ok, %{"agent_id" => router_id}} =
      SalixAgent.AgentControl.create(
        %{"name" => "Router", "role" => "router", "group_id" => group_id},
        tenant_id
      )

    {:ok, _} =
      SalixStore.CasRecord.update(SalixStore.Keys.ctl_group(group_id), fn group ->
        Map.put(group, "router_agent_id", router_id)
      end)

    {:ok, %{"agent_id" => worker_id}} =
      SalixAgent.AgentControl.create(
        %{"name" => "Worker", "role" => "worker", "group_id" => group_id},
        tenant_id
      )

    {tenant_id, group_id, router_id, worker_id}
  end

  describe "AgentModelLabel.format_runtime_label/2" do
    test "formats runtime and model pairs, own-login defaults, and bounds length" do
      assert AgentModelLabel.format_runtime_label("agy", "gemini-4-neon") ==
               "agy · gemini-4-neon"

      assert AgentModelLabel.format_runtime_label("  agy ", " gemini-4-neon  ") ==
               "agy · gemini-4-neon"

      assert AgentModelLabel.format_runtime_label("claude", nil) == "claude · runtime default"
      assert AgentModelLabel.format_runtime_label("claude", "  ") == "claude · runtime default"
      assert AgentModelLabel.format_runtime_label("custom_rt", nil) == "custom_rt"
      assert AgentModelLabel.format_runtime_label(nil, "gemini-4-neon") == "gemini-4-neon"
      assert AgentModelLabel.format_runtime_label("", "") == ""
      assert AgentModelLabel.format_runtime_label(nil, nil) == ""

      long = String.duplicate("x", 100)
      formatted = AgentModelLabel.format_runtime_label("agy", long)
      assert String.length(formatted) == 80
      assert String.starts_with?(formatted, "agy · xxx")
    end
  end

  describe "AgentModelLabel.resolve/3 CMFT hook" do
    test "honors CMFT bound workspace empty label without falling back to session_model" do
      {_tenant_id, group_id, _router_id, agent_id} = create_group_agents!()

      SystemsRuntime.put_env(:salix_im, :cmft_model_label_mod, FakeCmftModelLabel)

      SystemsRuntime.put_env(:salix_im, :test_cmft_model_label_fn, fn _conv, _agent ->
        {:ok, ""}
      end)

      session_model = %{"kind" => "catalog", "model" => "claude-opus-5-5"}
      conv = %{"agent_group_id" => group_id, "runs_on" => nil, "metadata" => %{}}

      assert AgentModelLabel.resolve(agent_id, session_model, conversation: conv) == ""
    end

    test "returns CMFT explicit runtime/model and managed station default" do
      {_tenant_id, group_id, _router_id, agent_id} = create_group_agents!()
      SystemsRuntime.put_env(:salix_im, :cmft_model_label_mod, FakeCmftModelLabel)

      session_model = %{"kind" => "catalog", "model" => "claude-opus-5-5"}
      conv = %{"agent_group_id" => group_id, "runs_on" => nil}

      SystemsRuntime.put_env(:salix_im, :test_cmft_model_label_fn, fn _conv, _agent ->
        {:ok, "codex · gpt-6"}
      end)

      assert AgentModelLabel.resolve(agent_id, session_model, conversation: conv) ==
               "codex · gpt-6"

      SystemsRuntime.put_env(:salix_im, :test_cmft_model_label_fn, fn _conv, _agent ->
        {:ok, "claude · runtime default"}
      end)

      assert AgentModelLabel.resolve(agent_id, session_model, conversation: conv) ==
               "claude · runtime default"
    end

    test "falls back to session_model on passthrough, explicit runs_on, triage, or independent station_binding" do
      {_tenant_id, group_id, _router_id, agent_id} = create_group_agents!()
      SystemsRuntime.put_env(:salix_im, :cmft_model_label_mod, FakeCmftModelLabel)

      session_model = %{"kind" => "catalog", "model" => "claude-opus-5-5"}

      SystemsRuntime.put_env(:salix_im, :test_cmft_model_label_fn, fn _conv, _agent ->
        :passthrough
      end)

      assert AgentModelLabel.resolve(agent_id, session_model,
               conversation: %{"agent_group_id" => group_id}
             ) == "claude-opus-5-5"

      SystemsRuntime.put_env(:salix_im, :test_cmft_model_label_fn, fn _conv, _agent ->
        {:ok, ""}
      end)

      assert AgentModelLabel.resolve(agent_id, session_model,
               conversation: %{
                 "agent_group_id" => group_id,
                 "runs_on" => %{"kind" => "sandbox"}
               }
             ) == "claude-opus-5-5"

      assert AgentModelLabel.resolve(agent_id, session_model,
               conversation: %{
                 "agent_group_id" => group_id,
                 "metadata" => %{"triage_investigation" => true}
               }
             ) == "claude-opus-5-5"

      assert AgentModelLabel.resolve(agent_id, session_model,
               conversation: %{
                 "agent_group_id" => group_id,
                 "source_refs" => %{"triage_investigation" => %{"id" => "tri_1"}}
               }
             ) == "claude-opus-5-5"

      {:ok, %{record: rec, revision: rev}} = SalixStore.AgentPGStore.read_config(agent_id)

      {:ok, _} =
        SalixStore.AgentPGStore.put_config(
          agent_id,
          Map.put(rec, "station_binding", %{
            "runs_on" => %{"kind" => "station", "device_id" => "dvc_1"},
            "model" => %{"provider" => "codex", "model" => "gpt-5"}
          }),
          rev
        )

      assert AgentModelLabel.resolve(agent_id, session_model,
               conversation: %{"agent_group_id" => group_id}
             ) == "codex · gpt-5"
    end
  end

  describe "TaskCardProjection.refresh/2 + refresh_model_label/4 + provider rendering" do
    test "refreshes model_label on :post and :update across Slack, Feishu, and Lark without polluting timeline" do
      {_tenant_id, group_id, router_id, worker_id} = create_group_agents!()

      SystemsRuntime.put_env(:salix_im, :cmft_model_label_mod, FakeCmftModelLabel)

      SystemsRuntime.put_env(:salix_im, :test_cmft_model_label_fn, fn _conv, _agent ->
        {:ok, ""}
      end)

      {:ok, task} =
        SalixCluster.TaskSchedules.create_task_conversation(
          group_id,
          router_id,
          worker_id,
          %{"title" => "Refresh Model Card", "content" => "Investigate"}
        )

      conversation_id = task["conversation_id"]
      {:ok, conv_record} = Conversations.get_group_conversation_record(group_id, conversation_id)
      {:ok, initial} = TaskCardProjection.initial_payload(conv_record)
      refute Map.has_key?(initial, "model_label")

      # 1. Reported model available before first :post -> initial :post immediately renders it
      SystemsRuntime.put_env(:salix_im, :test_cmft_reported_model_label_fn, fn _g, _c, _pid ->
        {:ok, "agy · model-a"}
      end)

      slack_initial =
        Map.merge(initial, %{
          "projection" => "slack_task_card",
          "task_id" => "comma_refresh_slack",
          "connect_id" => "con_1",
          "channel_id" => "C1",
          "thread_ts" => "1700000000.000100",
          "message_ts" => ""
        })

      {:ok, slack_card} =
        ConversationServer.ensure_group_conversation_provider_participant(
          group_id,
          conversation_id,
          ProviderConversationInput.provider_participant(
            %{
              "provider" => "slack",
              "projection" => "slack_task_card",
              "connect_id" => "con_1",
              "channel_id" => "C1",
              "thread_ts" => "1700000000.000100"
            },
            %{
              "role_label" => "task_card",
              "notification_filter" => %{"messages" => "all", "statuses" => "all"},
              "payload" => slack_initial
            }
          )
        )

      init_rec = %{
        "agent_group_id" => group_id,
        "conversation_id" => conversation_id,
        "conversation_title" => initial["title"],
        "conversation_status" => "active",
        "message_seq" => 1,
        "source_actor_type" => "system",
        "message_content" => "Task created",
        "message_metadata" => %{},
        "participant_payload" => slack_initial
      }

      assert {:ok, :post, posted, rendered_post} = SlackTaskCard.project(init_rec)
      assert posted["model_label"] == "agy · model-a"
      assert Jason.encode!(rendered_post) =~ "Model: agy · model-a"

      # 2. Enqueue a real refresh trigger and switch reported model to B on completed card
      assert :ok =
               TaskCardProjection.refresh_model_label(group_id, conversation_id, "turn_2")

      {:ok, messages} =
        Conversations.list_group_conversation_messages(group_id, conversation_id, limit: 50)

      refresh_msg =
        Enum.find(messages, fn msg ->
          get_in(msg, ["metadata", "task_card_model_refresh"]) == true and
            slack_card["participant_id"] in List.wrap(
              get_in(msg, ["delivery_filter", "participant_ids"])
            )
        end)

      assert refresh_msg != nil

      completed_a =
        Map.merge(posted, %{
          "message_ts" => "1700000001.000200",
          "lifecycle" => "completed",
          "output" => "Shipped PR #1",
          "render_repair_required" => false
        })

      SystemsRuntime.put_env(:salix_im, :test_cmft_reported_model_label_fn, fn _g, _c, _pid ->
        {:ok, "codex · model-b"}
      end)

      rec_b = delivery_rec(group_id, conversation_id, completed_a, refresh_msg)
      assert {:ok, :update, desired_b, rendered_b} = SlackTaskCard.project(rec_b)
      assert desired_b["model_label"] == "codex · model-b"
      assert desired_b["lifecycle"] == "completed"
      assert desired_b["output"] == "Shipped PR #1"
      assert desired_b["recent_messages"] == initial["recent_messages"]
      assert Jason.encode!(rendered_b) =~ "Model: codex · model-b"

      # 3. Same reported model -> :noop
      rec_noop = delivery_rec(group_id, conversation_id, desired_b, refresh_msg)
      assert {:ok, :noop, ^desired_b, nil} = SlackTaskCard.project(rec_noop)

      # 4. :passthrough or error keeps existing model_label (never wipes it)
      SystemsRuntime.put_env(:salix_im, :test_cmft_reported_model_label_fn, fn _g, _c, _pid ->
        :passthrough
      end)

      assert {:ok, :noop, kept_desired, nil} = SlackTaskCard.project(rec_noop)
      assert kept_desired["model_label"] == "codex · model-b"

      # 5. Identical refresh behavior on Feishu and Lark
      SystemsRuntime.put_env(:salix_im, :test_cmft_reported_model_label_fn, fn _g, _c, _pid ->
        {:ok, "agy · model-c"}
      end)

      for region <- [Region.feishu(), Region.lark()] do
        lark_payload =
          Map.merge(initial, %{
            "projection" => region.task_card_kind,
            "task_id" => "comma_refresh_" <> "#{region.provider}",
            "chat_id" => "oc_123",
            "reply_message_id" => "om_src",
            "card_message_id" => "om_card",
            "lifecycle" => "completed",
            "output" => "Shipped PR #1",
            "model_label" => "codex · model-b",
            "render_repair_required" => false
          })

        l_rec = delivery_rec(group_id, conversation_id, lark_payload, refresh_msg)
        assert {:ok, :update, l_desired, l_rendered} = TaskCard.project(l_rec, region)
        assert l_desired["model_label"] == "agy · model-c"
        assert l_desired["lifecycle"] == "completed"
        assert l_desired["output"] == "Shipped PR #1"
        assert Jason.encode!(l_rendered) =~ "Model: agy · model-c"
      end
    end
  end

  defp delivery_rec(group_id, conversation_id, payload, msg) do
    %{
      "agent_group_id" => group_id,
      "conversation_id" => conversation_id,
      "conversation_title" => payload["title"],
      "conversation_status" => payload["lifecycle"],
      "message_seq" => msg["seq"],
      "source_actor_type" => msg["actor_type"],
      "message_content" => msg["content"],
      "message_metadata" => msg["metadata"],
      "participant_payload" => payload
    }
  end
end
