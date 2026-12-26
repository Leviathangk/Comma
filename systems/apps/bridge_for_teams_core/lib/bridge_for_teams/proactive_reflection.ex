defmodule BridgeForTeams.ProactiveReflection do
  @moduledoc """
  Two-tier system-level proactive reflection for active `"standard"` Agent Swarms:

    * **2-hour reflection** (`"2h"`): checks due `follow_up` items, recent group
      activity, alerts/PRs, dropped threads, and (when running on a bound Monoid
      workspace) active or stalled workspace chats; pushes worthwhile issues to
      root cause, a 90%-ready draft, or a targeted internal ask, and exits quietly
      when nothing needs action.
    * **Daily reflection** (`"daily"`): starts from UTC 01:00 once per day to
      review short/long-term goals, recurring pitfalls, and cross-project blind
      spots; encourages workspace-native `chat_create(for: "me")` critique when a
      Monoid workspace is active, and distills proven procedures into slim Swarm
      skills (`skill.create` + `/.runtime/skills/<id>/SKILL.md`) while keeping
      volatile owners/rules in unified memory (`knowledge.*`).

  In preset mode, the Worker installs two persistent Task Loops. Each wake
  checks billing and activity again. A quiet run leaves its Task active.

  Legacy mode reserves one Task per UTC slot through the existing Group and
  request identity key (12 two-hour slots and one daily slot). The watches
  settle quiet one-shot Tasks without waking the Router.
  """

  require Logger

  import Ecto.Query

  alias BridgeForTeams.Repo
  alias BridgeForTeams.Salix.Client
  alias BridgeForTeams.Schema.{Organization, Project}

  @default_batch 10
  @recent_conversations_limit 15
  @two_hours_seconds 7_200
  @two_hours_ms @two_hours_seconds * 1_000
  @one_day_ms 86_400 * 1_000
  @seven_days_ms 7 * @one_day_ms
  @daily_start_hour_utc 1
  @terminal_statuses ~w(completed failed cancelled archived)

  @doc """
  Evaluates at most `batch_size` (default `10`) eligible active `"standard"`
  Swarms after `after_project_id` and creates due proactive reflection Tasks.
  """
  @spec run_due(keyword()) :: {:ok, map()}
  def run_due(opts \\ []) when is_list(opts) do
    batch(opts, &evaluate_swarm/4)
  end

  @doc false
  def batch(opts, evaluate) do
    now = Keyword.get_lazy(opts, :now, &SystemsClock.utc_now/0)
    batch_size = Keyword.get(opts, :batch_size, @default_batch)
    after_project_id = Keyword.get(opts, :after_project_id)
    context_store = Keyword.get(opts, :context_store, default_context_store())

    rows = list_eligible_projects(batch_size, after_project_id)

    next_cursor =
      if length(rows) < batch_size do
        nil
      else
        {last_project, _org} = List.last(rows)
        last_project.id
      end

    results =
      Enum.map(rows, fn {project, org} ->
        {project.id, safe_evaluate_swarm(project, org, now, context_store, evaluate)}
      end)

    started =
      Enum.reduce(results, 0, fn {_pid, outcomes}, acc ->
        acc + Enum.count(outcomes, &match?({:started, _cadence, _slot_key}, &1))
      end)

    {:ok,
     %{
       checked: length(rows),
       started: started,
       next_cursor: next_cursor,
       results: results
     }}
  end

  defp safe_evaluate_swarm(project, org, now, context_store, evaluate) do
    evaluate.(project, org, now, context_store)
  rescue
    exception ->
      Logger.warning(
        "bridge_for_teams.proactive_reflection.swarm_failed #{Exception.message(exception)}"
      )

      [{:error, :swarm_failed}]
  catch
    kind, reason ->
      Logger.warning(
        "bridge_for_teams.proactive_reflection.swarm_crashed kind=#{inspect(kind)} reason=#{inspect(reason)}"
      )

      [{:error, :swarm_failed}]
  end

  defp list_eligible_projects(batch_size, after_project_id) do
    base = eligible_projects(batch_size)

    query =
      if is_binary(after_project_id) and after_project_id != "" do
        from([p, o] in base, where: p.id > ^after_project_id)
      else
        base
      end

    Repo.all(query)
  end

  defp eligible_projects(batch_size) do
    from(p in Project,
      join: o in Organization,
      on: o.id == p.org_id,
      where:
        o.status == "active" and
          p.kind == "standard" and
          p.status == "active" and
          is_nil(p.archived_at) and
          not is_nil(p.salix_group_id) and
          p.salix_group_id != "",
      order_by: [asc: p.id],
      limit: ^batch_size,
      select: {p, o}
    )
  end

  @doc false
  def preset_prompt(group_id, cadence, now) when cadence in ["2h", "daily"] do
    with {project, org} <-
           Repo.one(from([p, _] in eligible_projects(1), where: p.salix_group_id == ^group_id)),
         :ok <- check_billing(org),
         {:ok, conversations} <- fetch_recent_conversations(group_id) do
      ms = DateTime.to_unix(now, :millisecond)
      since = ms - if(cadence == "2h", do: @two_hours_ms, else: @seven_days_ms)

      ctx = %{
        project: project,
        conversations: conversations,
        loop_cache: %{},
        context_store: default_context_store()
      }

      {active, _} = eligible_activity(ctx, cadence, since, ms, now)

      cond do
        not active ->
          {:skip, :idle}

        running_reflection?(conversations, ms) ->
          {:skip, :pending_wake}

        true ->
          start = iso_second(DateTime.from_unix!(since, :millisecond))
          bound = has_monoid_workspace?(project)

          prompt =
            if cadence == "2h",
              do: build_2h_prompt(start, bound),
              else: build_daily_prompt(Date.to_iso8601(DateTime.to_date(now)), start, bound)

          {:deliver,
           prompt <>
             "\nFor a quiet run use end_turn(outcome: \"done\", no_reply: true) in Cloud or loop.quiet in CMFT when available. On a station, Cloud VM or sandbox without these tools, finish silently without a Task message. Only use im_api.internal.send_message for one verified handoff."}
      end
    else
      nil -> {:skip, :inactive}
      {:skip, :billing_blocked} -> {:skip, :unentitled}
      _ -> {:skip, :gate_error}
    end
  end

  defp eligible_activity(ctx, cadence, since, ms, now) do
    {active, ctx} = has_non_reflection_activity?(ctx, since, ms)

    due =
      cond do
        active ->
          true

        cadence == "daily" ->
          fetch_due_follow_ups(ctx.project.id, now, ctx.context_store) != []

        true ->
          fetch_due_follow_ups(
            ctx.project.id,
            now,
            ctx.context_store,
            DateTime.add(now, -@two_hours_seconds, :second)
          )
          |> has_newly_due_follow_up?(since, ms)
      end

    {due, ctx}
  end

  defp evaluate_swarm(
         %Project{} = project,
         %Organization{} = org,
         %DateTime{} = now,
         context_store
       ) do
    with :ok <- check_billing(org),
         {:ok, router_id} <- fetch_router_agent_id(project.salix_group_id),
         {:ok, conversations} <- fetch_recent_conversations(project.salix_group_id) do
      now_ms = DateTime.to_unix(now, :millisecond)

      if running_reflection?(conversations, now_ms) do
        [{:skipped, :reflection_in_progress}]
      else
        eval_ctx = %{
          project: project,
          router_id: router_id,
          conversations: conversations,
          now: now,
          now_ms: now_ms,
          context_store: context_store,
          loop_cache: %{}
        }

        {outcome_2h, eval_ctx} = maybe_start_2h(eval_ctx)

        case outcome_2h do
          {:started, "2h", _slot_key} ->
            [outcome_2h, {:skipped, :daily_deferred_after_2h}]

          {:skipped, :reflection_in_progress} ->
            [{:skipped, :reflection_in_progress}]

          _other ->
            {outcome_daily, _eval_ctx} = maybe_start_daily(eval_ctx)
            [outcome_2h, outcome_daily]
        end
      end
    else
      {:skip, reason} -> [{:skipped, reason}]
    end
  end

  def check_billing(%Organization{billing_account_id: account_id}) do
    case BillingCore.TeamsAccess.check(account_id) do
      {:ok, _entitlement} -> :ok
      _other -> {:skip, :billing_blocked}
    end
  end

  def fetch_router_agent_id(group_id) do
    case Client.impl().get_group(group_id) do
      {:ok, %{"router_agent_id" => router_id}}
      when is_binary(router_id) and router_id != "" ->
        {:ok, router_id}

      _other ->
        {:skip, :missing_router}
    end
  end

  defp fetch_recent_conversations(group_id) do
    case Client.impl().list_group_conversations(group_id, limit: @recent_conversations_limit) do
      {:ok, %{"data" => conversations}} when is_list(conversations) ->
        {:ok, conversations}

      _other ->
        {:skip, :conversations_unavailable}
    end
  end

  defp fetch_due_follow_ups(project_id, %DateTime{} = now, context_store, due_after \\ nil) do
    opts =
      [
        kinds: ["follow_up"],
        knowledge_scopes: ~w(project),
        due_before: now,
        limit: 1
      ]
      |> then(fn base ->
        if match?(%DateTime{}, due_after),
          do: Keyword.put(base, :due_after, due_after),
          else: base
      end)

    case context_store.list_active_context(project_id, opts) do
      {:ok, entries} when is_list(entries) -> entries
      _other -> []
    end
  rescue
    exception ->
      Logger.warning(
        "bridge_for_teams.proactive_reflection.follow_ups_failed #{Exception.message(exception)}"
      )

      []
  catch
    :exit, _reason -> []
  end

  defp maybe_start_2h(
         %{project: project, conversations: conversations, now: now, now_ms: now_ms} = ctx
       ) do
    group_id = project.salix_group_id
    slot = div(DateTime.to_unix(now), @two_hours_seconds)
    slot_key = "cft-proactive-2h:#{group_id}:#{slot}"
    since_ms = now_ms - @two_hours_ms

    case slot_state(group_id, conversations, slot_key, "2h", now_ms) do
      :running ->
        {{:skipped, :reflection_in_progress}, ctx}

      :exists ->
        {{:skipped, :slot_exists}, ctx}

      :unavailable ->
        {{:skipped, :slot_lookup_unavailable}, ctx}

      :missing ->
        {eligible?, ctx} = eligible_activity(ctx, "2h", since_ms, now_ms, now)

        if not eligible? do
          {{:skipped, :idle_2h}, ctx}
        else
          slot_start_dt = DateTime.from_unix!(slot * @two_hours_seconds)
          slot_start_iso = iso_second(slot_start_dt)
          window_label = format_window_label(slot_start_dt)
          has_monoid? = has_monoid_workspace?(project)

          attrs = %{
            "title" => "Proactive reflection 2h #{window_label}",
            "content" => build_2h_prompt(slot_start_iso, has_monoid?),
            "client_request_id" => slot_key,
            "conversation_metadata" => %{
              "proactive_reflection" => %{
                "cadence" => "2h",
                "slot_key" => slot_key,
                "window_since" => slot_start_iso,
                "has_monoid_workspace" => has_monoid?
              }
            }
          }

          {create_reflection_task(group_id, ctx.router_id, attrs, "2h", slot_key), ctx}
        end
    end
  end

  defp maybe_start_daily(%{now: %DateTime{hour: hour}} = ctx) when hour < @daily_start_hour_utc,
    do: {{:skipped, :before_daily_hour}, ctx}

  defp maybe_start_daily(
         %{project: project, conversations: conversations, now: now, now_ms: now_ms} = ctx
       ) do
    group_id = project.salix_group_id
    today = DateTime.to_date(now)
    date = Date.to_iso8601(today)
    slot_key = "cft-proactive-daily:#{group_id}:#{date}"
    since_ms = now_ms - @seven_days_ms

    case slot_state(group_id, conversations, slot_key, "daily", now_ms) do
      :exists ->
        {{:skipped, :slot_exists}, ctx}

      :unavailable ->
        {{:skipped, :slot_lookup_unavailable}, ctx}

      :missing ->
        {eligible?, ctx} = eligible_activity(ctx, "daily", since_ms, now_ms, now)

        if not eligible? do
          {{:skipped, :idle_daily}, ctx}
        else
          lookback_since = Date.to_iso8601(Date.add(today, -7)) <> "T00:00:00Z"
          has_monoid? = has_monoid_workspace?(project)

          attrs = %{
            "title" => "Daily reflection #{date}",
            "content" => build_daily_prompt(date, lookback_since, has_monoid?),
            "client_request_id" => slot_key,
            "conversation_metadata" => %{
              "proactive_reflection" => %{
                "cadence" => "daily",
                "slot_key" => slot_key,
                "window_since" => lookback_since,
                "has_monoid_workspace" => has_monoid?
              }
            }
          }

          {create_reflection_task(group_id, ctx.router_id, attrs, "daily", slot_key), ctx}
        end
    end
  end

  defp create_reflection_task(group_id, router_id, attrs, cadence, slot_key) do
    case Client.call_optional(:create_placed_task_conversation, [group_id, router_id, attrs]) do
      {:ok, %{"inserted" => false}} ->
        {:already_started, cadence, slot_key}

      {:ok, _conversation} ->
        {:started, cadence, slot_key}

      {:error, {:conflict, _reason}} ->
        {:already_started, cadence, slot_key}

      {:error, reason} ->
        Logger.warning(
          "bridge_for_teams.proactive_reflection.create_failed cadence=#{cadence} reason=#{inspect(reason)}"
        )

        {:error, cadence, reason}
    end
  end

  defp running_reflection?(conversations, now_ms) do
    Enum.any?(conversations, &running_reflection_conversation?(&1, now_ms))
  end

  defp running_reflection_conversation?(conv, now_ms) do
    cutoff_ms = now_ms - @two_hours_ms

    get_in(conv, ["metadata", "proactive_reflection", "preset"]) != true and
      reflection_conversation?(conv) and
      not terminal_or_archived?(conv) and
      case conversation_updated_ms(conv) do
        ms when is_integer(ms) -> ms >= cutoff_ms
        _ -> false
      end
  end

  defp slot_state(group_id, conversations, slot_key, cadence, now_ms) do
    if Enum.any?(conversations, fn conv ->
         get_in(conv, ["metadata", "proactive_reflection", "slot_key"]) == slot_key
       end) do
      :exists
    else
      case Client.call_optional(:lookup_task_create_request, [group_id, slot_key]) do
        {:ok, %{"disposition" => "not_created"}} ->
          :missing

        {:ok, %{"disposition" => "created", "conversation_id" => conv_id}}
        when cadence == "2h" and is_binary(conv_id) and conv_id != "" ->
          case Client.impl().get_group_conversation(group_id, conv_id) do
            {:ok, conv} when is_map(conv) ->
              if running_reflection_conversation?(conv, now_ms), do: :running, else: :exists

            _other ->
              :unavailable
          end

        {:ok, %{"disposition" => "created"}} ->
          :exists

        {:ok, %{"disposition" => "reserved_task_unavailable"}} ->
          :exists

        {:error, :unsupported} ->
          :missing

        {:error, _reason} ->
          :unavailable
      end
    end
  end

  defp has_non_reflection_activity?(ctx, since_ms, now_ms) do
    candidates =
      Enum.filter(ctx.conversations, fn conv ->
        in_window?(conv, since_ms, now_ms) and
          not reflection_conversation?(conv) and
          not scheduled_conversation?(conv)
      end)

    cond do
      candidates == [] ->
        {false, ctx}

      Enum.any?(candidates, &(not agent_task_conversation?(&1))) ->
        {true, ctx}

      true ->
        task_ids =
          candidates
          |> Enum.map(& &1["conversation_id"])
          |> Enum.filter(&(is_binary(&1) and &1 != ""))
          |> Enum.uniq()

        ctx = prefetch_task_loops(ctx, task_ids)

        has_non_loop? =
          Enum.any?(task_ids, fn conv_id ->
            not Map.get(ctx.loop_cache, conv_id, true)
          end)

        {has_non_loop?, ctx}
    end
  end

  defp in_window?(conv, since_ms, now_ms) do
    case conversation_updated_ms(conv) do
      ms when is_integer(ms) -> ms >= since_ms and ms <= now_ms
      _ -> false
    end
  end

  defp agent_task_conversation?(%{"kind" => "agent_task", "conversation_id" => conv_id})
       when is_binary(conv_id) and conv_id != "",
       do: true

  defp agent_task_conversation?(_conv), do: false

  defp prefetch_task_loops(ctx, task_ids) do
    missing_ids = Enum.reject(task_ids, &Map.has_key?(ctx.loop_cache, &1))

    if missing_ids == [] do
      ctx
    else
      entries =
        case Client.call_optional(:get_task_loops, [ctx.project.salix_group_id, missing_ids]) do
          {:ok, loops} when is_map(loops) ->
            Map.new(missing_ids, fn id -> {id, not is_nil(Map.get(loops, id))} end)

          # Fail closed: treat any batch read error as a Loop so a read failure
          # never wakes an idle Swarm.
          _other ->
            Map.new(missing_ids, fn id -> {id, true} end)
        end

      %{ctx | loop_cache: Map.merge(ctx.loop_cache, entries)}
    end
  end

  defp scheduled_conversation?(%{"schedule" => %{"schedule_id" => id}})
       when is_binary(id) and id != "",
       do: true

  defp scheduled_conversation?(_conv), do: false

  defp has_newly_due_follow_up?(due_follow_ups, since_ms, now_ms) do
    Enum.any?(due_follow_ups, fn entry ->
      case to_ms(Map.get(entry, :next_check_at) || Map.get(entry, "next_check_at")) do
        ms when is_integer(ms) -> ms >= since_ms and ms <= now_ms
        _ -> false
      end
    end)
  end

  defp reflection_conversation?(%{"metadata" => %{"proactive_reflection" => meta}})
       when is_map(meta) and map_size(meta) > 0,
       do: true

  defp reflection_conversation?(_conv), do: false

  defp terminal_or_archived?(conv) do
    conv["status"] in @terminal_statuses or not is_nil(conv["archived_at"])
  end

  defp conversation_updated_ms(conv) do
    to_ms(conv["updated_at"] || conv["created_at"])
  end

  defp has_monoid_workspace?(%Project{
         execution_mode: "cmft",
         cmft_workspace_device_id: device_id
       })
       when is_binary(device_id),
       do: String.trim(device_id) != ""

  defp has_monoid_workspace?(_project), do: false

  defp build_2h_prompt(slot_start_iso, has_monoid?) do
    workspace_hint =
      if has_monoid? do
        "- Check active or stalled sessions in the bound Monoid workspace for stuck work or missing follow-through.\n"
      else
        ""
      end

    """
    Background 2-hour proactive reflection (slot starting #{slot_start_iso}).

    Inspect what happened in this Swarm and decide on your own whether anything deserves deeper action:
    - Check due follow-ups via `knowledge.search`, plus recent group threads, alerts, open PRs, and dropped or half-finished threads.
    #{workspace_hint}- When you find a real issue or opportunity, push it boldly to root cause, a 90%-ready draft, or a targeted internal ask to the right teammate.
    - If nothing warrants action, finish quietly without posting any task message (use `no_reply: true` in Cloud; do not call `im_api.internal.send_message` in CMFT) so the Router stays undisturbed.
    - Only when you have verified high-value findings, a 90%-ready draft, a targeted ask, or a `knowledge.*` update for the Router to record, post one concise handoff message in this Task for the Router.
    """
    |> String.trim()
  end

  defp build_daily_prompt(date, lookback_since, has_monoid?) do
    workspace_critique =
      if has_monoid? do
        """
        - A team Monoid workspace is bound: when evaluating high-leverage changes or blind spots, consider using workspace-native `chat_create(for: "me")` to pull 1-2 different team-enabled models for independent review. Follow learned model and review rules in unified memory. Use `chat_archive` to archive temporary chats when done.
        """
      else
        ""
      end

    """
    Background daily reflection for #{date} (lookback since #{lookback_since}).

    Step back across the Swarm's recent work:
    - Review short- and long-term goals, recurring pitfalls, stalled follow-ups (via `knowledge.search`), and hidden cross-project issues the team has not noticed yet.
    #{workspace_critique}- Distill repeatable, proven workflows or pitfall guides into concise Swarm skills (`skill.create` + `/.runtime/skills/<id>/SKILL.md`). Keep volatile owners, assignments, and changing team rules in unified memory (`knowledge.*`) rather than hardcoding them into skills.
    - Push high-value findings to concrete drafts, fixes, or targeted internal asks.
    - If there are no high-value findings, finish quietly without posting any task message (use `no_reply: true` in Cloud; do not call `im_api.internal.send_message` in CMFT) so the Router stays undisturbed.
    - Only when you have verified high-value findings, a 90%-ready draft, a targeted ask, or a `knowledge.*` update for the Router to record, post one concise handoff message in this Task for the Router.
    """
    |> String.trim()
  end

  defp format_window_label(%DateTime{} = dt) do
    date = Date.to_iso8601(DateTime.to_date(dt))
    hour = dt.hour |> Integer.to_string() |> String.pad_leading(2, "0")
    "#{date} #{hour}:00Z"
  end

  defp iso_second(%DateTime{} = dt), do: dt |> DateTime.truncate(:second) |> DateTime.to_iso8601()

  defp to_ms(ms) when is_integer(ms), do: ms
  defp to_ms(%DateTime{} = dt), do: DateTime.to_unix(dt, :millisecond)

  defp to_ms(value) when is_binary(value) do
    case DateTime.from_iso8601(String.trim(value)) do
      {:ok, dt, _offset} -> DateTime.to_unix(dt, :millisecond)
      _ -> nil
    end
  end

  defp to_ms(_other), do: nil

  defp default_context_store do
    :bridge_for_teams_core
    |> SystemsRuntime.get_env(__MODULE__, [])
    |> Keyword.get(:context_store, SalixStore.TriageProductRuntime)
  end
end
