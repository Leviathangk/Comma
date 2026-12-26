defmodule BridgeForTeams.Repo.Migrations.IndexCmftTurnUsagesWorkerSessionLatest do
  use Ecto.Migration

  # Expand only. Partial covering index for reading the latest CMFT Worker
  # session model (`BridgeForTeams.Cmft.latest_worker_session_model/3`). Old
  # releases do not read it. Built concurrently so writes do not wait.
  @disable_ddl_transaction true
  @disable_migration_lock true

  @index_name "cmft_turn_usages_worker_session_latest_idx"
  @index_definition "ON cmft_turn_usages (project_id, agent_id, cft_session_id, occurred_at DESC, created_at DESC, id DESC) WHERE role = 'worker' AND cft_session_id IS NOT NULL"

  def up do
    execute(fn -> drop_invalid_index(@index_name) end)
    execute("CREATE INDEX CONCURRENTLY IF NOT EXISTS #{@index_name} #{@index_definition}")
  end

  def down do
    execute("DROP INDEX CONCURRENTLY IF EXISTS #{@index_name}")
  end

  # PostgreSQL leaves an invalid index if a concurrent build is interrupted.
  defp drop_invalid_index(name) do
    repo = repo()

    case repo.query!(
           "SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass($1)",
           [name]
         ).rows do
      [[false]] -> repo.query!("DROP INDEX CONCURRENTLY IF EXISTS #{name}")
      _ -> :ok
    end
  end
end
