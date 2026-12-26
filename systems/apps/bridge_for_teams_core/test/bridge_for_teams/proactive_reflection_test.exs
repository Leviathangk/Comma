defmodule BridgeForTeams.ProactiveReflectionTest do
  use BridgeForTeams.DataCase, async: false

  alias BridgeForTeams.{Orgs, ProactiveReflection, Repo}
  alias BridgeForTeams.Schema.Project

  # 2026-12-25 04:30:00Z — UTC hour >= 1 so daily slot is eligible unless tested earlier.
  @now ~U[2026-12-25 04:30:00.000000Z]
  @now_ms DateTime.to_unix(@now, :millisecond)

  defmodule FakeSalixClient do
    @state_key {__MODULE__, :state}

    def configure(state) do
      init_state =
        state
        |> Map.put_new(:created, [])
        |> Map.put_new(:create_requests, %{})
        |> Map.put_new(:lookup_error, nil)
        |> Map.put_new(:conversations_by_id, %{})
        |> Map.put_new(:task_loops, %{})
        |> Map.put_new(:task_loops_error, nil)
        |> Map.put_new(:loop_lookups, [])
        |> Map.put_new(:raise_on_groups, MapSet.new())

      {:ok, agent} = Agent.start_link(fn -> init_state end)
      SystemsRuntime.PersistentTerm.put(@state_key, agent)
      agent
    end

    def cleanup(agent) do
      SystemsRuntime.PersistentTerm.erase(@state_key)
      if Process.alive?(agent), do: Agent.stop(agent)
    end

    def created_tasks do
      Agent.get(agent!(), &Enum.reverse(&1.created))
    end

    def loop_lookups do
      Agent.get(agent!(), &Enum.reverse(&1.loop_lookups))
    end

    def put_conversations(group_id, conversations) do
      Agent.update(agent!(), fn state ->
        put_in(state, [:conversations, group_id], conversations)
      end)
    end

    def put_create_result(result) do
      Agent.update(agent!(), &Map.put(&1, :create_result, result))
    end

    def create_preset_reflection_task(%{
          "group_id" => group,
          "router_id" => router,
          "task" => task
        }) do
      case SystemsRuntime.get_env(:bridge_for_teams_core, :preset_create_error) do
        nil -> create_placed_task_conversation(group, router, task)
        reason -> {:error, reason}
      end
    end

    def install_calls, do: Agent.get(agent!(), &Map.get(&1, :install_calls, 0))

    def install_reflection_loop(group, id, cadence, %{"name" => name}) do
      Agent.get_and_update(agent!(), fn state ->
        state = Map.update(state, :install_calls, 1, &(&1 + 1))

        case state.task_loops[{group, id}] do
          %{"status" => "pending"} ->
            view = %{"status" => "active", "name" => name, "cadence" => cadence}
            {{:ok, :installed}, put_in(state, [:task_loops, {group, id}], view)}

          _ ->
            {{:ok, :unchanged}, state}
        end
      end)
    end

    def status(group, id, status) do
      Agent.update(agent!(), &put_in(&1, [:task_loops, {group, id}], %{"status" => status}))
    end

    def put_task_loops_error(error) do
      Agent.update(agent!(), &Map.put(&1, :task_loops_error, error))
    end

    def put_lookup_error(error) do
      Agent.update(agent!(), &Map.put(&1, :lookup_error, error))
    end

    def put_conversation_by_id(group_id, conv_id, conv) do
      Agent.update(agent!(), fn state ->
        put_in(state, [:conversations_by_id, {group_id, conv_id}], conv)
      end)
    end

    def clear_create_requests do
      Agent.update(agent!(), &%{&1 | create_requests: %{}})
    end

    def get_group(group_id) do
      Agent.get(agent!(), fn state ->
        if MapSet.member?(state.raise_on_groups, group_id) do
          :raise
        else
          case Map.get(state.groups, group_id) do
            nil -> {:error, :not_found}
            router_id -> {:ok, %{"group_id" => group_id, "router_agent_id" => router_id}}
          end
        end
      end)
      |> case do
        :raise -> raise "simulated get_group failure for #{group_id}"
        other -> other
      end
    end

    def list_group_conversations(group_id, opts) do
      limit = Keyword.get(opts, :limit, 200)

      Agent.get(agent!(), fn state ->
        convs = state.conversations |> Map.get(group_id, []) |> Enum.take(limit)
        {:ok, %{"data" => convs, "has_more" => false}}
      end)
    end

    def get_task_loops(group_id, conversation_ids) do
      Agent.get_and_update(agent!(), fn state ->
        result =
          case state.task_loops_error do
            nil ->
              found =
                Enum.reduce(conversation_ids, %{}, fn conv_id, acc ->
                  case Map.get(state.task_loops, {group_id, conv_id}) do
                    nil -> acc
                    view -> Map.put(acc, conv_id, view)
                  end
                end)

              {:ok, found}

            err ->
              err
          end

        {result, %{state | loop_lookups: [{group_id, conversation_ids} | state.loop_lookups]}}
      end)
    end

    def lookup_task_create_request(group_id, request_identity) do
      Agent.get(agent!(), fn state ->
        case state.lookup_error do
          nil ->
            case Map.get(state.create_requests, {group_id, request_identity}) do
              nil -> {:ok, %{"disposition" => "not_created"}}
              disposition -> {:ok, disposition}
            end

          err ->
            err
        end
      end)
    end

    def get_group_conversation(group_id, conversation_id) do
      Agent.get(agent!(), fn state ->
        case Map.get(state.conversations_by_id, {group_id, conversation_id}) do
          nil ->
            state.conversations
            |> Map.get(group_id, [])
            |> Enum.find(&(&1["conversation_id"] == conversation_id))
            |> case do
              nil -> {:error, :not_found}
              conv -> {:ok, conv}
            end

          conv ->
            {:ok, conv}
        end
      end)
    end

    def create_placed_task_conversation(group_id, router_agent_id, attrs) do
      Agent.get_and_update(agent!(), fn state ->
        record = %{group_id: group_id, router_agent_id: router_agent_id, attrs: attrs}

        case Map.get(state, :create_result, :ok) do
          :ok ->
            conv_id = "cnv1_#{length(state.created) + 1}"

            conv = %{
              "conversation_id" => conv_id,
              "kind" => "agent_task",
              "status" => "active",
              "updated_at" => Map.get(state, :now_ms, 0),
              "metadata" => attrs["conversation_metadata"] || %{}
            }

            updated_convs =
              Map.update(state.conversations, group_id, [conv], fn existing ->
                [conv | existing]
              end)

            req_id = attrs["client_request_id"]

            updated_reqs =
              if is_binary(req_id) and req_id != "" do
                Map.put(state.create_requests, {group_id, req_id}, %{
                  "disposition" => "created",
                  "conversation_id" => conv_id
                })
              else
                state.create_requests
              end

            {{:ok, conv},
             %{
               state
               | created: [record | state.created],
                 task_loops:
                   if(attrs["loop"],
                     do: Map.put(state.task_loops, {group_id, conv_id}, %{"status" => "pending"}),
                     else: state.task_loops
                   ),
                 create_requests: updated_reqs,
                 conversations: updated_convs
             }}

          {:ok, _} = ok_override ->
            {ok_override, %{state | created: [record | state.created]}}

          {:error, _} = err ->
            {err, %{state | created: [record | state.created]}}
        end
      end)
    end

    defp agent!, do: SystemsRuntime.PersistentTerm.get(@state_key)
  end

  defmodule FakeContextStore do
    @state_key {__MODULE__, :state}

    def configure(entries_by_project \\ %{}) do
      {:ok, agent} = Agent.start_link(fn -> %{entries: entries_by_project, calls: []} end)
      SystemsRuntime.PersistentTerm.put(@state_key, agent)
      agent
    end

    def cleanup(agent) do
      SystemsRuntime.PersistentTerm.erase(@state_key)
      if Process.alive?(agent), do: Agent.stop(agent)
    end

    def calls do
      Agent.get(SystemsRuntime.PersistentTerm.get(@state_key), &Enum.reverse(&1.calls))
    end

    def list_active_context(project_id, opts) do
      Agent.get_and_update(SystemsRuntime.PersistentTerm.get(@state_key), fn state ->
        calls = [{project_id, opts} | state.calls]

        result =
          case Map.get(state.entries, project_id, {:ok, []}) do
            {:ok, entries} when is_list(entries) ->
              {:ok, apply_due_filters(entries, opts)}

            other ->
              other
          end

        {result, %{state | calls: calls}}
      end)
    end

    defp apply_due_filters(entries, opts) do
      due_before = Keyword.get(opts, :due_before)
      due_after = Keyword.get(opts, :due_after)
      limit = Keyword.get(opts, :limit, 50)

      entries
      |> Enum.filter(fn entry ->
        ts = Map.get(entry, :next_check_at) || Map.get(entry, "next_check_at")

        cond do
          is_nil(due_before) and is_nil(due_after) ->
            true

          not match?(%DateTime{}, ts) ->
            false

          true ->
            before_ok = is_nil(due_before) or DateTime.compare(ts, due_before) != :gt
            after_ok = is_nil(due_after) or DateTime.compare(ts, due_after) != :lt
            before_ok and after_ok
        end
      end)
      |> Enum.sort_by(fn entry ->
        case Map.get(entry, :next_check_at) || Map.get(entry, "next_check_at") do
          %DateTime{} = dt -> DateTime.to_unix(dt, :microsecond)
          _ -> 0
        end
      end)
      |> Enum.take(limit)
    end
  end

  setup do
    for key <- [ProactiveReflection, ProactiveReflection.Worker] do
      previous = SystemsRuntime.fetch_env(:bridge_for_teams_core, key)

      on_exit(fn ->
        case previous do
          {:ok, value} -> SystemsRuntime.put_env(:bridge_for_teams_core, key, value)
          :error -> SystemsRuntime.delete_env(:bridge_for_teams_core, key)
        end
      end)
    end

    prev_client = SystemsRuntime.get_env(:bridge_for_teams_core, :salix_client)

    on_exit(fn ->
      if is_nil(prev_client) do
        SystemsRuntime.delete_env(:bridge_for_teams_core, :salix_client)
      else
        SystemsRuntime.put_env(:bridge_for_teams_core, :salix_client, prev_client)
      end
    end)

    :ok
  end

  defp uniq, do: SystemsRuntime.Proc.unique_integer([:positive, :monotonic])

  defp insert_org!(attrs \\ %{}) do
    attrs = Map.new(attrs)
    n = uniq()

    {:ok, org} =
      Orgs.create_org(%{
        name: Map.get(attrs, :name, "Org #{n}"),
        slug: Map.get(attrs, :slug, "org-#{n}")
      })

    case Map.get(attrs, :status) do
      nil ->
        org

      status ->
        org
        |> Ecto.Changeset.change(status: status)
        |> Repo.update!()
    end
  end

  defp insert_project!(org, attrs \\ %{}) do
    attrs = Map.new(attrs)
    n = uniq()
    group_id = Map.get(attrs, :salix_group_id, "grp_reflect_#{n}")

    %Project{
      org_id: org.id,
      name: Map.get(attrs, :name, "Swarm #{n}"),
      slug: if(Map.get(attrs, :archived_at), do: nil, else: "swarm-#{n}"),
      kind: Map.get(attrs, :kind, "standard"),
      status: Map.get(attrs, :status, "active"),
      salix_group_id: group_id,
      archived_at: Map.get(attrs, :archived_at),
      execution_mode: Map.get(attrs, :execution_mode, "cloud"),
      cmft_workspace_device_id: Map.get(attrs, :cmft_workspace_device_id),
      cmft_workspace_mode: Map.get(attrs, :cmft_workspace_mode)
    }
    |> Repo.insert!()
  end

  defp with_fakes(groups, conversations, follow_ups, opts \\ [], fun) do
    salix_agent =
      FakeSalixClient.configure(%{
        groups: groups,
        conversations: conversations,
        now_ms: @now_ms,
        create_requests: Keyword.get(opts, :create_requests, %{}),
        conversations_by_id: Keyword.get(opts, :conversations_by_id, %{}),
        task_loops: Keyword.get(opts, :task_loops, %{}),
        task_loops_error: Keyword.get(opts, :task_loops_error),
        raise_on_groups: Keyword.get(opts, :raise_on_groups, MapSet.new())
      })

    store_agent = FakeContextStore.configure(follow_ups)
    SystemsRuntime.put_env(:bridge_for_teams_core, :salix_client, FakeSalixClient)

    try do
      fun.()
    after
      FakeSalixClient.cleanup(salix_agent)
      FakeContextStore.cleanup(store_agent)
    end
  end

  test "idle swarm with no activity and no due follow-ups creates zero tasks" do
    org = insert_org!()
    project = insert_project!(org)

    stale_conv = %{
      "conversation_id" => "cnv1_old",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 10 * 86_400_000,
      "metadata" => %{}
    }

    with_fakes(
      %{project.salix_group_id => "agt_router_1"},
      %{project.salix_group_id => [stale_conv]},
      %{},
      fn ->
        assert {:ok, %{checked: 1, started: 0}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert FakeSalixClient.created_tasks() == []
      end
    )
  end

  test "recent human activity triggers deterministic 2h task without runs_on or follow-up db query" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id
    slot = div(DateTime.to_unix(@now), 7_200)
    expected_slot_key = "cft-proactive-2h:#{group_id}:#{slot}"

    recent_conv = %{
      "conversation_id" => "cnv1_recent",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 15 * 60_000,
      "metadata" => %{}
    }

    with_fakes(
      %{group_id => "agt_router_2"},
      %{group_id => [recent_conv]},
      %{},
      fn ->
        assert {:ok, %{checked: 1, started: 1}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert [%{group_id: ^group_id, router_agent_id: "agt_router_2", attrs: attrs1}] =
                 FakeSalixClient.created_tasks()

        assert attrs1["client_request_id"] == expected_slot_key
        refute Map.has_key?(attrs1, "runs_on")
        assert is_binary(attrs1["content"]) and byte_size(attrs1["content"]) > 0
        # Follow-up store is lazily skipped when conversation activity already qualifies.
        assert FakeContextStore.calls() == []

        assert %{
                 "proactive_reflection" => %{
                   "cadence" => "2h",
                   "slot_key" => ^expected_slot_key,
                   "window_since" => "2026-12-25T04:00:00Z",
                   "has_monoid_workspace" => false
                 }
               } = attrs1["conversation_metadata"]

        # Replaying the same slot at a different second produces identical attrs for idempotency.
        FakeSalixClient.put_conversations(group_id, [recent_conv])
        FakeSalixClient.clear_create_requests()
        later_same_slot = DateTime.add(@now, 47, :second)

        assert {:ok, %{started: 1}} =
                 ProactiveReflection.run_due(
                   now: later_same_slot,
                   context_store: FakeContextStore
                 )

        assert [_, %{attrs: attrs2}] = FakeSalixClient.created_tasks()
        assert attrs2 == attrs1
      end
    )
  end

  test "old due follow-up with no recent activity skips 2h cadence and triggers daily cadence" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id

    old_follow_up = %{
      entry_id: "ctx_old_fu",
      kind: "follow_up",
      state: :active,
      next_check_at: DateTime.add(@now, -12 * 3_600, :second),
      payload: %{"subject" => "billing-alert-77", "value" => "Verify invoice sync"}
    }

    with_fakes(
      %{group_id => "agt_router_3"},
      %{group_id => []},
      %{project.id => {:ok, [old_follow_up]}},
      fn ->
        # Before UTC 01:00: neither 2h nor daily triggers for an old follow-up.
        early_now = ~U[2026-12-25 00:30:00.000000Z]

        assert {:ok, %{started: 0}} =
                 ProactiveReflection.run_due(now: early_now, context_store: FakeContextStore)

        assert FakeSalixClient.created_tasks() == []

        # At UTC 04:30: 2h still skips, daily triggers once.
        assert {:ok, %{started: 1}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert [%{attrs: attrs}] = FakeSalixClient.created_tasks()
        assert attrs["client_request_id"] == "cft-proactive-daily:#{group_id}:2026-12-25"
        assert attrs["conversation_metadata"]["proactive_reflection"]["cadence"] == "daily"

        assert attrs["conversation_metadata"]["proactive_reflection"]["window_since"] ==
                 "2026-12-18T00:00:00Z"
      end
    )
  end

  test "newly due follow-up in 2h window triggers 2h reflection with DateTime due_before" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id

    fresh_follow_up = %{
      entry_id: "ctx_fresh_fu",
      kind: "follow_up",
      state: :active,
      next_check_at: DateTime.add(@now, -20 * 60, :second),
      payload: %{"subject" => "pr-review-991", "value" => "Check staging rollout"}
    }

    with_fakes(
      %{group_id => "agt_router_4"},
      %{group_id => []},
      %{project.id => {:ok, [fresh_follow_up]}},
      fn ->
        assert {:ok, %{started: 1}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert [%{attrs: attrs}] = FakeSalixClient.created_tasks()
        assert attrs["conversation_metadata"]["proactive_reflection"]["cadence"] == "2h"

        assert [{project_id, opts}] = FakeContextStore.calls()
        assert project_id == project.id
        assert %DateTime{} = opts[:due_before]
        assert %DateTime{} = opts[:due_after]
        assert opts[:limit] == 1
      end
    )
  end

  test "20 old overdue follow-ups do not starve a 21st newly due follow-up in 2h window" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id

    old_backlog =
      for idx <- 1..20 do
        %{
          entry_id: "ctx_old_fu_#{idx}",
          kind: "follow_up",
          state: :active,
          next_check_at: DateTime.add(@now, -(10 + idx) * 3_600, :second),
          payload: %{"subject" => "old-#{idx}", "value" => "Old overdue item #{idx}"}
        }
      end

    newly_due = %{
      entry_id: "ctx_newly_due_21",
      kind: "follow_up",
      state: :active,
      next_check_at: DateTime.add(@now, -15 * 60, :second),
      payload: %{"subject" => "fresh-21", "value" => "Newly due follow-up"}
    }

    with_fakes(
      %{group_id => "agt_router_starve"},
      %{group_id => []},
      %{project.id => {:ok, old_backlog ++ [newly_due]}},
      fn ->
        assert {:ok, %{started: 1}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert [%{attrs: attrs}] = FakeSalixClient.created_tasks()
        assert attrs["conversation_metadata"]["proactive_reflection"]["cadence"] == "2h"

        assert [{project_id, opts}] = FakeContextStore.calls()
        assert project_id == project.id
        assert opts[:due_before] == @now
        assert opts[:due_after] == DateTime.add(@now, -7_200, :second)
        assert opts[:limit] == 1
      end
    )
  end

  test "deduplicates same slot, does not starve daily on 2h replay/conflict, and skips while reflection is running" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id
    slot = div(DateTime.to_unix(@now), 7_200)
    slot_key_2h = "cft-proactive-2h:#{group_id}:#{slot}"
    slot_key_daily = "cft-proactive-daily:#{group_id}:2026-12-25"

    recent_conv = %{
      "conversation_id" => "cnv1_activity",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 10 * 60_000,
      "metadata" => %{}
    }

    with_fakes(
      %{group_id => "agt_router_5"},
      %{group_id => [recent_conv]},
      %{},
      fn ->
        # 1. Conflict or idempotent replay (%{"inserted" => false}) on 2h is handled as
        # :already_started and does NOT defer daily on this tick.
        FakeSalixClient.put_create_result({:ok, %{"inserted" => false}})

        assert {:ok,
                %{
                  started: 0,
                  results: [
                    {_,
                     [
                       {:already_started, "2h", ^slot_key_2h},
                       {:already_started, "daily", ^slot_key_daily}
                     ]}
                  ]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert length(FakeSalixClient.created_tasks()) == 2

        FakeSalixClient.put_create_result({:error, {:conflict, "already exists"}})

        assert {:ok,
                %{
                  started: 0,
                  results: [
                    {_,
                     [
                       {:already_started, "2h", ^slot_key_2h},
                       {:already_started, "daily", ^slot_key_daily}
                     ]}
                  ]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert length(FakeSalixClient.created_tasks()) == 4

        # 2. Running reflection task updated within 2h blocks any new task.
        FakeSalixClient.put_create_result(:ok)

        running_reflection = %{
          "conversation_id" => "cnv1_running_ref",
          "kind" => "agent_task",
          "status" => "active",
          "updated_at" => @now_ms - 5 * 60_000,
          "metadata" => %{
            "proactive_reflection" => %{"cadence" => "2h", "slot_key" => "other-slot"}
          }
        }

        FakeSalixClient.put_conversations(group_id, [running_reflection, recent_conv])
        before_count = length(FakeSalixClient.created_tasks())

        assert {:ok, %{started: 0, results: [{_, [{:skipped, :reflection_in_progress}]}]}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert length(FakeSalixClient.created_tasks()) == before_count

        # 3. Completed reflections with same slot_keys prevent re-creating either slot.
        completed_2h = %{
          "conversation_id" => "cnv1_done_2h",
          "kind" => "agent_task",
          "status" => "completed",
          "updated_at" => @now_ms - 5 * 60_000,
          "metadata" => %{
            "proactive_reflection" => %{"cadence" => "2h", "slot_key" => slot_key_2h}
          }
        }

        completed_daily = %{
          "conversation_id" => "cnv1_done_daily",
          "kind" => "agent_task",
          "status" => "completed",
          "updated_at" => @now_ms - 5 * 60_000,
          "metadata" => %{
            "proactive_reflection" => %{"cadence" => "daily", "slot_key" => slot_key_daily}
          }
        }

        FakeSalixClient.put_conversations(group_id, [completed_2h, completed_daily, recent_conv])

        assert {:ok, %{started: 0}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert length(FakeSalixClient.created_tasks()) == before_count
      end
    )
  end

  test "sets has_monoid_workspace only when execution_mode is cmft and workspace device is bound" do
    org = insert_org!()

    cmft_bound_project =
      insert_project!(org,
        execution_mode: "cmft",
        cmft_workspace_device_id: "dev_monoid_workspace_1",
        cmft_workspace_mode: "full"
      )

    cloud_with_device_project =
      insert_project!(org,
        execution_mode: "cloud",
        cmft_workspace_device_id: "dev_monoid_workspace_2",
        cmft_workspace_mode: "full"
      )

    cloud_project = insert_project!(org, execution_mode: "cloud")

    recent_conv = %{
      "conversation_id" => "cnv1_recent",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 5 * 60_000,
      "metadata" => %{}
    }

    with_fakes(
      %{
        cmft_bound_project.salix_group_id => "agt_router_cmft",
        cloud_with_device_project.salix_group_id => "agt_router_cloud_dev",
        cloud_project.salix_group_id => "agt_router_cloud"
      },
      %{
        cmft_bound_project.salix_group_id => [recent_conv],
        cloud_with_device_project.salix_group_id => [recent_conv],
        cloud_project.salix_group_id => [recent_conv]
      },
      %{},
      fn ->
        assert {:ok, %{checked: 3, started: 3}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        by_group =
          FakeSalixClient.created_tasks()
          |> Map.new(fn %{group_id: gid, attrs: attrs} ->
            {gid, attrs["conversation_metadata"]["proactive_reflection"]["has_monoid_workspace"]}
          end)

        assert by_group[cmft_bound_project.salix_group_id] == true
        assert by_group[cloud_with_device_project.salix_group_id] == false
        assert by_group[cloud_project.salix_group_id] == false
      end
    )
  end

  test "skips inactive orgs, archived or non-standard projects, and blocked billing accounts" do
    active_org = insert_org!()
    inactive_org = insert_org!(status: "suspended")
    blocked_billing_org = insert_org!()

    Ecto.Adapters.SQL.query!(
      BillingCore.Repo,
      "UPDATE billing_accounts SET teams_subscription_required = true WHERE id = $1",
      [blocked_billing_org.billing_account_id]
    )

    _archived = insert_project!(active_org, archived_at: @now)
    _cxo = insert_project!(active_org, kind: "cxo")
    _privacy = insert_project!(active_org, kind: "privacy")
    _inactive_org_project = insert_project!(inactive_org)
    blocked_project = insert_project!(blocked_billing_org)

    recent_conv = %{
      "conversation_id" => "cnv1_recent",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 5 * 60_000,
      "metadata" => %{}
    }

    with_fakes(
      %{blocked_project.salix_group_id => "agt_router_blocked"},
      %{blocked_project.salix_group_id => [recent_conv]},
      %{},
      fn ->
        assert {:ok, %{checked: 1, started: 0, results: [{_, [{:skipped, :billing_blocked}]}]}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert FakeSalixClient.created_tasks() == []
      end
    )
  end

  test "rotates bounded batches across ticks using cursor" do
    org = insert_org!()
    p1 = insert_project!(org)
    p2 = insert_project!(org)

    recent_conv = %{
      "conversation_id" => "cnv1_recent",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 5 * 60_000,
      "metadata" => %{}
    }

    with_fakes(
      %{p1.salix_group_id => "agt_r1", p2.salix_group_id => "agt_r2"},
      %{p1.salix_group_id => [recent_conv], p2.salix_group_id => [recent_conv]},
      %{},
      fn ->
        assert {:ok, %{checked: 1, started: 1, next_cursor: cursor1}} =
                 ProactiveReflection.run_due(
                   now: @now,
                   batch_size: 1,
                   context_store: FakeContextStore
                 )

        assert is_binary(cursor1)

        assert {:ok, %{checked: 1, started: 1, next_cursor: cursor2}} =
                 ProactiveReflection.run_due(
                   now: @now,
                   batch_size: 1,
                   after_project_id: cursor1,
                   context_store: FakeContextStore
                 )

        assert is_binary(cursor2)

        assert {:ok, %{checked: 0, started: 0, next_cursor: nil}} =
                 ProactiveReflection.run_due(
                   now: @now,
                   batch_size: 1,
                   after_project_id: cursor2,
                   context_store: FakeContextStore
                 )

        assert length(FakeSalixClient.created_tasks()) == 2
      end
    )
  end

  test "excludes scheduled tasks and batches TaskLoop lookups in one RPC per group" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id
    recent_ts = @now_ms - 5 * 60_000

    # Real list_group_conversations entries carry no "loop" key.
    loop_task_1 = %{
      "conversation_id" => "cnv1_real_loop_1",
      "kind" => "agent_task",
      "status" => "active",
      "updated_at" => recent_ts,
      "metadata" => %{}
    }

    loop_task_2 = %{
      "conversation_id" => "cnv1_real_loop_2",
      "kind" => "agent_task",
      "status" => "active",
      "updated_at" => recent_ts - 60_000,
      "metadata" => %{}
    }

    loop_task_3 = %{
      "conversation_id" => "cnv1_real_loop_3",
      "kind" => "agent_task",
      "status" => "active",
      "updated_at" => recent_ts - 120_000,
      "metadata" => %{}
    }

    scheduled_task = %{
      "conversation_id" => "cnv1_sched",
      "kind" => "agent_task",
      "status" => "completed",
      "updated_at" => recent_ts,
      "schedule" => %{"schedule_id" => "sch_123", "command" => "check"},
      "metadata" => %{}
    }

    normal_task = %{
      "conversation_id" => "cnv1_normal_task",
      "kind" => "agent_task",
      "status" => "completed",
      "updated_at" => recent_ts,
      "metadata" => %{}
    }

    with_fakes(
      %{group_id => "agt_router_loop"},
      %{group_id => [loop_task_1, loop_task_2, loop_task_3, scheduled_task]},
      %{},
      [
        task_loops: %{
          {group_id, "cnv1_real_loop_1"} => %{
            "trigger" => %{"kind" => "interval"},
            "status" => "active"
          },
          {group_id, "cnv1_real_loop_2"} => %{
            "trigger" => %{"kind" => "interval"},
            "status" => "active"
          },
          {group_id, "cnv1_real_loop_3"} => %{
            "trigger" => %{"kind" => "interval"},
            "status" => "active"
          }
        }
      ],
      fn ->
        assert {:ok,
                %{
                  checked: 1,
                  started: 0,
                  results: [{_, [{:skipped, :idle_2h}, {:skipped, :idle_daily}]}]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert FakeSalixClient.created_tasks() == []

        # Single batch RPC for all 3 agent_task conversations (reused across 2h + daily in the same tick).
        assert [{^group_id, looked_up_ids}] = FakeSalixClient.loop_lookups()

        assert Enum.sort(looked_up_ids) == [
                 "cnv1_real_loop_1",
                 "cnv1_real_loop_2",
                 "cnv1_real_loop_3"
               ]

        # Batch lookup error fails closed (never wakes an idle Swarm).
        FakeSalixClient.put_conversations(group_id, [normal_task])
        FakeSalixClient.put_task_loops_error({:error, :unavailable})

        assert {:ok,
                %{
                  checked: 1,
                  started: 0,
                  results: [{_, [{:skipped, :idle_2h}, {:skipped, :idle_daily}]}]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert FakeSalixClient.created_tasks() == []

        # When batch lookup succeeds and includes a non-loop agent_task, 2h reflection triggers.
        FakeSalixClient.put_task_loops_error(nil)
        FakeSalixClient.put_conversations(group_id, [loop_task_1, normal_task])

        assert {:ok, %{checked: 1, started: 1}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert length(FakeSalixClient.created_tasks()) == 1
      end
    )
  end

  test "15 normal conversations pushing 2h reflection off page deduplicate 2h via PK lookup without starving daily, while running 2h defers daily" do
    org = insert_org!()
    project = insert_project!(org)
    group_id = project.salix_group_id
    slot = div(DateTime.to_unix(@now), 7_200)
    slot_key_2h = "cft-proactive-2h:#{group_id}:#{slot}"
    slot_key_daily = "cft-proactive-daily:#{group_id}:2026-12-25"

    normal_convs =
      for idx <- 1..15 do
        %{
          "conversation_id" => "cnv1_human_activity_#{idx}",
          "kind" => "user_chat",
          "status" => "active",
          "updated_at" => @now_ms - idx * 60_000,
          "metadata" => %{}
        }
      end

    completed_2h = %{
      "conversation_id" => "cnv1_done_2h_offpage",
      "kind" => "agent_task",
      "status" => "completed",
      "updated_at" => @now_ms - 25 * 60_000,
      "metadata" => %{
        "proactive_reflection" => %{
          "cadence" => "2h",
          "slot_key" => slot_key_2h
        }
      }
    }

    # 15 normal chats fill list_group_conversations(limit: 15), pushing completed_2h off-page.
    # O(1) PK lookup finds completed_2h -> skips 2h (:slot_exists) and starts daily normally!
    with_fakes(
      %{group_id => "agt_router_pk"},
      %{group_id => normal_convs},
      %{},
      [
        create_requests: %{
          {group_id, slot_key_2h} => %{
            "disposition" => "created",
            "conversation_id" => "cnv1_done_2h_offpage"
          }
        },
        conversations_by_id: %{
          {group_id, "cnv1_done_2h_offpage"} => completed_2h
        }
      ],
      fn ->
        assert {:ok,
                %{
                  checked: 1,
                  started: 1,
                  results: [
                    {_,
                     [
                       {:skipped, :slot_exists},
                       {:started, "daily", ^slot_key_daily}
                     ]}
                  ]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert [%{attrs: attrs}] = FakeSalixClient.created_tasks()
        assert attrs["client_request_id"] == slot_key_daily

        # When the off-page 2h reflection is still active/running, daily is deferred.
        running_2h = Map.put(completed_2h, "status", "active")
        FakeSalixClient.put_conversation_by_id(group_id, "cnv1_done_2h_offpage", running_2h)
        FakeSalixClient.put_conversations(group_id, normal_convs)

        assert {:ok,
                %{
                  checked: 1,
                  started: 0,
                  results: [{_, [{:skipped, :reflection_in_progress}]}]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        # PK lookup error fails closed (does not create duplicate reflection).
        FakeSalixClient.put_lookup_error({:error, :unavailable})

        assert {:ok,
                %{
                  checked: 1,
                  started: 0,
                  results: [
                    {_,
                     [
                       {:skipped, :slot_lookup_unavailable},
                       {:skipped, :slot_lookup_unavailable}
                     ]}
                  ]
                }} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        assert length(FakeSalixClient.created_tasks()) == 1
      end
    )
  end

  test "isolates an exception in one swarm so subsequent swarms in the batch still run" do
    org = insert_org!()
    p1 = insert_project!(org)
    p2 = insert_project!(org)

    # Ensure the failing project sorts first by UUID.
    [first, second] = Enum.sort_by([p1, p2], & &1.id)

    recent_conv = %{
      "conversation_id" => "cnv1_recent",
      "kind" => "user_chat",
      "status" => "active",
      "updated_at" => @now_ms - 5 * 60_000,
      "metadata" => %{}
    }

    with_fakes(
      %{
        first.salix_group_id => "agt_r_first",
        second.salix_group_id => "agt_r_second"
      },
      %{
        first.salix_group_id => [recent_conv],
        second.salix_group_id => [recent_conv]
      },
      %{},
      [raise_on_groups: MapSet.new([first.salix_group_id])],
      fn ->
        assert {:ok, %{checked: 2, started: 1, results: results}} =
                 ProactiveReflection.run_due(now: @now, context_store: FakeContextStore)

        by_pid = Map.new(results)
        assert by_pid[first.id] == [{:error, :swarm_failed}]
        assert [{:started, "2h", _}, {:skipped, :daily_deferred_after_2h}] = by_pid[second.id]

        assert [%{group_id: gid}] = FakeSalixClient.created_tasks()
        assert gid == second.salix_group_id
      end
    )
  end

  test "a deleted Task stays unavailable and an unknown disposition is logged" do
    group = insert_project!(insert_org!()).salix_group_id
    key = "cft-preset-loop-2h:#{group}"

    requests = %{
      {group, key} => %{"disposition" => "reserved_task_unavailable"},
      {group, "cft-preset-loop-daily:#{group}"} => %{"disposition" => "unknown"}
    }

    with_fakes(%{group => "agt_router"}, %{}, %{}, [create_requests: requests], fn ->
      log =
        ExUnit.CaptureLog.capture_log(fn ->
          for _ <- 1..2 do
            assert {:ok, %{started: 0}} = BridgeForTeams.PresetReflectionLoops.ensure_seeded([])
          end
        end)

      assert log =~ "unexpected_disposition"
      assert FakeSalixClient.created_tasks() == []
      assert FakeSalixClient.install_calls() == 0
    end)
  end

  test "an older Salix node cannot fall back to an ordinary Task" do
    group = insert_project!(insert_org!()).salix_group_id

    with_fakes(%{group => "agt_router"}, %{}, %{}, fn ->
      try do
        for failure <- [:undef, {:exception, %UndefinedFunctionError{}}] do
          SystemsRuntime.put_env(:bridge_for_teams_core, :preset_create_error, failure)
          assert {:ok, %{started: 0}} = BridgeForTeams.PresetReflectionLoops.ensure_seeded([])
          assert FakeSalixClient.created_tasks() == []
        end
      after
        SystemsRuntime.delete_env(:bridge_for_teams_core, :preset_create_error)
      end

      assert {:ok, %{started: 2}} = BridgeForTeams.PresetReflectionLoops.ensure_seeded([])
    end)
  end

  test "preset mode seeds once, repairs a pending install and respects admin decisions" do
    project = insert_project!(insert_org!())
    group = project.salix_group_id
    worker = ProactiveReflection.Worker

    with_fakes(%{group => "agt_router"}, %{}, %{}, fn ->
      SystemsRuntime.put_env(:bridge_for_teams_core, worker, enabled: true, mode: :preset_loops)
      assert {:ok, %{started: 2}} = worker.tick(now: @now)
      assert {:ok, %{started: 0}} = worker.tick(now: @now)

      attrs =
        Map.new(FakeSalixClient.created_tasks(), fn %{attrs: a} ->
          {a["client_request_id"], a["loop"]["cadence"]}
        end)

      assert attrs == %{
               "cft-preset-loop-2h:#{group}" => %{"every_minutes" => 120},
               "cft-preset-loop-daily:#{group}" => %{"cron" => "15 2 * * *", "timezone" => "UTC"}
             }

      FakeSalixClient.status(group, "cnv1_1", "paused")
      FakeSalixClient.status(group, "cnv1_2", "ended")
      assert {:ok, %{started: 0}} = worker.tick(now: @now)
      FakeSalixClient.status(group, "cnv1_1", "pending")
      assert {:ok, %{started: 1}} = worker.tick(now: @now)
      assert length(FakeSalixClient.created_tasks()) == 2
      SystemsRuntime.put_env(:bridge_for_teams_core, worker, enabled: true, mode: :legacy)
      assert {:skip, :mode_legacy} = BridgeForTeams.PresetReflectionLoops.wake(group, "daily")

      FakeSalixClient.put_conversations(group, [%{"kind" => "user_chat", "updated_at" => @now_ms}])

      assert {:ok, %{started: 1}} = worker.tick(now: @now, context_store: FakeContextStore)
    end)
  end

  test "eligibility is checked again at each wake, including billing and bound workspace" do
    org = insert_org!()
    project = insert_project!(org)
    group = project.salix_group_id

    SystemsRuntime.put_env(:bridge_for_teams_core, ProactiveReflection,
      context_store: FakeContextStore
    )

    with_fakes(
      %{},
      %{},
      %{project.id => {:ok, [%{next_check_at: DateTime.add(@now, -9000, :second)}]}},
      fn ->
        assert {:skip, :idle} = ProactiveReflection.preset_prompt(group, "2h", @now)
        assert {:deliver, cloud} = ProactiveReflection.preset_prompt(group, "daily", @now)
        assert [{_, short}, {_, daily}] = FakeContextStore.calls()
        assert short[:due_after] == DateTime.add(@now, -7200, :second)
        assert daily[:due_before] == @now
        refute Keyword.has_key?(daily, :due_after)

        FakeSalixClient.put_conversations(group, [
          %{"kind" => "user_chat", "updated_at" => @now_ms}
        ])

        assert {:deliver, first} = ProactiveReflection.preset_prompt(group, "2h", @now)

        assert {:deliver, second} =
                 ProactiveReflection.preset_prompt(group, "2h", DateTime.add(@now, 60, :second))

        refute first == second

        Repo.update!(
          Ecto.Changeset.change(project,
            execution_mode: "cmft",
            cmft_workspace_device_id: "dev_bound",
            cmft_workspace_mode: "full"
          )
        )

        assert {:deliver, bound} = ProactiveReflection.preset_prompt(group, "daily", @now)
        refute bound == cloud

        Ecto.Adapters.SQL.query!(
          BillingCore.Repo,
          "UPDATE billing_accounts SET teams_subscription_required = true WHERE id = $1",
          [org.billing_account_id]
        )

        assert {:skip, :unentitled} = ProactiveReflection.preset_prompt(group, "daily", @now)
      end
    )
  end

  test "production stays disabled and staging can switch back to one-shot Tasks" do
    env = %{
      "COMMA_ENVIRONMENT" => "prod",
      "COMMA_SUBSYSTEMS" => "alert_router",
      "COMMA_RELEASE_JOB" => nil,
      "ALERT_ROUTER_DATABASE_URL" => "ecto://unused:unused@localhost/unused",
      "CFT_PROACTIVE_REFLECTION_ENABLED" => nil,
      "CFT_PROACTIVE_REFLECTION_MODE" => nil
    }

    previous = Map.new(env, fn {key, _} -> {key, System.get_env(key)} end)
    on_exit(fn -> System.put_env(previous) end)
    System.put_env(env)

    read = fn ->
      Path.expand("../../../../config/runtime.exs", __DIR__)
      |> Config.Reader.read!(env: :prod, target: :host)
      |> get_in([:bridge_for_teams_core, ProactiveReflection.Worker])
    end

    refute read.()[:enabled]
    System.put_env("COMMA_ENVIRONMENT", "staging")
    assert read.()[:enabled]
    assert read.()[:mode] == :preset_loops
    System.put_env("CFT_PROACTIVE_REFLECTION_MODE", "legacy")
    assert read.()[:mode] == :legacy
  end
end
