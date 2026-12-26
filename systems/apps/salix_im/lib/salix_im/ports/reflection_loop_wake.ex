defmodule SalixIM.Ports.ReflectionLoopWake do
  @moduledoc "The product decides whether a preset Task has work for this tick."
  @callback wake(String.t(), String.t()) :: {:deliver, String.t()} | {:skip, atom()}

  def wake(group, cadence) do
    case SystemsRuntime.get_env(:salix_im, :proactive_reflection_wake_gate) do
      nil -> {:skip, :gate_missing}
      module -> module.wake(group, cadence)
    end
  end
end
