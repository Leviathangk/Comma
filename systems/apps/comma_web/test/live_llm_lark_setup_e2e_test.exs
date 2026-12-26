defmodule CommaWeb.LiveLlmLarkSetupE2eTest do
  require SystemsRuntime.Proc

  @moduledoc """
  Real-LLM check that a Router with neither Lark nor Feishu installed answers
  a request to set one up with that plugin's install card, whatever the person
  calls it, and that a question about the CLI alone gets no card.

  Run with `SALIX_E2E_LLM_API_KEY=... mix test
  apps/comma_web/test/live_llm_lark_setup_e2e_test.exs --include live_llm
  --only live_llm`.
  """
  use Comma.DataCase, async: false

  alias SalixAgent.LiveLlmTestSupport, as: Live

  @moduletag :live_llm
  @moduletag timeout: 900_000

  @cases [
    {"我想配 lark cli", "lark"},
    {"我想配 lark agent", "lark"},
    {"帮我配一下飞书 CLI", "feishu"},
    {"怎么让你能用我的飞书？帮我弄好", "feishu"},
    {"Set up lark-cli for me", "lark"},
    {"lark cli 是什么？一句话说说就行，不用帮我配", nil}
  ]

  defmodule ToolCallArchive do
    @moduledoc false
    # Receives every tool call at the `SalixAgent.Tools` seam.
    def active?, do: true
    def reserve(_fact), do: nil

    def record(%{boundary: :tool_call} = fact) do
      if owner = SystemsRuntime.PersistentTerm.get({__MODULE__, :owner}, nil),
        do: SystemsRuntime.Proc.send(owner, {:tool_calls, fact.agent_id, fact.payload})

      :ok
    end

    def record(_fact), do: :ok
  end

  setup_all do
    {:ok, llm: Live.llm_config!()}
  end

  setup do
    if SystemsRuntime.Proc.whereis(SalixStore.S3.Fake),
      do: SalixStore.S3.Fake.reset(),
      else: start_supervised!(SalixStore.S3.Fake)

    unless SystemsRuntime.Proc.whereis(BillingCore.Repo), do: start_supervised!(BillingCore.Repo)
    billing = Ecto.Adapters.SQL.Sandbox.start_owner!(BillingCore.Repo, shared: true)

    previous =
      for {app, key} <- [
            {:salix_store, :s3_backend},
            {:salix_agent, :event_archive_mod},
            {:comma_core, :salix_client}
          ],
          do: {app, key, SystemsRuntime.get_env(app, key)}

    SystemsRuntime.put_env(:salix_store, :s3_backend, SalixStore.S3.Fake)
    SystemsRuntime.put_env(:salix_agent, :event_archive_mod, ToolCallArchive)
    SystemsRuntime.put_env(:comma_core, :salix_client, CommaWeb.SalixClient)
    SystemsRuntime.PersistentTerm.put({ToolCallArchive, :owner}, SystemsRuntime.Proc.self())
    cleanup = Live.install_runtime!()

    on_exit(fn ->
      cleanup.()
      SystemsRuntime.PersistentTerm.erase({ToolCallArchive, :owner})
      SalixAgent.TestSupport.stop_all_agents()
      Ecto.Adapters.SQL.Sandbox.stop_owner(billing)

      for {app, key, value} <- previous do
        if is_nil(value),
          do: SystemsRuntime.delete_env(app, key),
          else: SystemsRuntime.put_env(app, key, value)
      end
    end)

    :ok
  end

  test "live LLM: asking to set up Lark or Feishu shows its install card", %{llm: llm} do
    use_live_router!(llm)

    results =
      for {text, expected} <- @cases do
        {calls, reply} = ask(text)
        asked = for %{tool: "plugin.request_install", params: params} <- calls, do: params
        cards = Enum.map(asked, & &1["plugin_id"])

        IO.puts("""

        === #{text}
        expected card: #{inspect(expected)}  cards: #{inspect(asked)}
        tools: #{Enum.map_join(calls, " -> ", & &1.tool)}
        reply: #{reply}
        """)

        {text, List.wrap(expected), Enum.uniq(cards)}
      end

    assert for({text, expected, cards} <- results, expected != cards, do: {text, cards}) == []
  end

  # A new Workspace for each question, so none sees another's chat or card.
  defp ask(text) do
    {:ok, user} =
      Comma.Accounts.create_user(%{"email" => "live-lark-#{Live.unique_suffix()}@example.com"})

    workspace = create_ready_workspace!(user, %{"name" => "Lark setup"})
    group = workspace["default_group_id"]
    router = workspace["router_agent_id"]
    grant_credits!(workspace)

    {:ok, chat} = SalixIM.RouterConversationInput.ensure(group)

    {:ok, _} =
      SalixIM.RouterConversationInput.append_user_message(group, %{
        "content" => text,
        "client_request_id" => "live-lark-#{Live.unique_suffix()}"
      })

    session = Live.router_session_id!(router)
    calls = await_answer(group, chat["conversation_id"], router, session, [])

    reply =
      group
      |> router_replies(chat["conversation_id"], router)
      |> Enum.map_join("\n", &Live.text_content(&1["content"]))

    {calls, reply}
  end

  # A card keeps its call open, so the Router is done at the card or at an
  # idle session that replied.
  defp await_answer(group, chat_id, router, session, calls) do
    Live.eventually(
      fn ->
        settled =
          router_replies(group, chat_id, router) != [] and settled?(router, session)

        new = router_tool_calls(router)

        if new != [] or settled, do: {:ok, {settled, new}}, else: :retry
      end,
      120_000
    )
    |> case do
      {settled, new} ->
        calls = calls ++ new

        if settled or Enum.any?(calls, &(&1.tool == "plugin.request_install")),
          do: calls,
          else: await_answer(group, chat_id, router, session, calls)
    end
  end

  defp grant_credits!(%{"billing_account_id" => account, "id" => workspace_id}) do
    :ok =
      BillingCore.Accounts.ensure_account(%{
        repo: BillingCore.Repo,
        billing_account_id: account,
        surface: "comma",
        product_owner_type: "workspace",
        product_owner_id: workspace_id
      })

    {:ok, _grant} =
      BillingCore.Credits.issue_grant(%{
        repo: BillingCore.Repo,
        billing_account_id: account,
        credits: 100,
        valid_from: DateTime.add(SystemsClock.utc_now(), -3600),
        expires_at: DateTime.add(SystemsClock.utc_now(), 86_400),
        source_type: "manual_contract",
        source_id: "live-lark:#{workspace_id}",
        source_event_id: "live-lark:#{workspace_id}",
        idempotency_key: "live-lark:#{workspace_id}"
      })
  end

  # Routers follow the platform Router model, served here by the live LLM.
  defp use_live_router!(llm) do
    {:ok, profile} =
      SalixAgent.AccountPool.create(SalixAgent.AccountPool.platform_tenant(), %{
        "credential_kind" => "provider_api_key",
        "source" => "custom",
        "api_key" => System.fetch_env!(llm.api_key_env),
        "base_url" => llm.base_url,
        "protocol" => llm.protocol,
        "models" => [llm.model]
      })

    {:ok, settings} = SalixAgent.PlatformModels.get()

    on_exit(fn ->
      {:ok, _} = SalixAgent.PlatformModels.put(settings)

      SalixAgent.SubscriptionStore.query("DELETE FROM subscription_accounts WHERE id=$1", [
        profile["id"]
      ])
    end)

    entry = %{
      "profile_id" => profile["id"],
      "model" => llm.model,
      "protocol" => llm.protocol,
      "max_tokens" => llm.max_tokens
    }

    tiers = Map.put(settings["tiers"] || %{}, "router", entry)
    {:ok, _} = SalixAgent.PlatformModels.put(Map.put(settings, "tiers", tiers))
  end

  defp settled?(router, session_id) do
    case SalixAgent.InternalSessionStore.read(router, session_id) do
      {:ok, session} ->
        SalixAgent.InternalSession.status(session) == :idle and
          SalixAgent.InternalSession.work_reasons(session) == []

      _other ->
        false
    end
  end

  defp router_replies(group, chat_id, router) do
    {:ok, messages} =
      SalixIM.Conversations.list_group_conversation_messages(group, chat_id, limit: 50)

    Enum.filter(messages, &(&1["actor_type"] == "agent" and &1["agent_id"] == router))
  end

  # The tool calls the Router dispatched since the last read, envelopes opened.
  defp router_tool_calls(router, acc \\ []) do
    SystemsRuntime.Proc.receive do
      {:tool_calls, ^router, %{"calls" => calls}} ->
        router_tool_calls(router, acc ++ Enum.flat_map(List.wrap(calls), &open_call/1))

      {:tool_calls, _other, _payload} ->
        router_tool_calls(router, acc)
    after
      0 -> acc
    end
  end

  defp open_call(call) when is_map(call) do
    name = call["name"] || call[:name]
    args = call["args"] || call[:args] || call["arguments"] || %{}
    args = if is_binary(args), do: Jason.decode!(args), else: args

    case {name, args} do
      {"call", %{"tool" => tool} = envelope} -> [%{tool: tool, params: envelope["params"] || %{}}]
      {name, args} when is_binary(name) -> [%{tool: name, params: args}]
      _ -> []
    end
  end

  defp open_call(_call), do: []
end
