defmodule SalixAgent.Loops.Reflection do
  @moduledoc false
  def program do
    """
    #include "spinfoam.h"

    static void number(sf_handle args, const char *key, sf_i64 n) {
      sf_handle value = sf_json_number(n);
      sf_json_set(args, key, value);
      sf_drop(value);
    }

    SF_MAIN sf_i64 main(void) {
      sf_i64 due = -1;
      for (;;) {
        sf_handle args = sf_json_object();
        if (due >= 0) number(args, "after_ms", due);
        sf_handle reply = sf_host_call("loop.next_run", args, 10000);
        sf_drop(args);
        if (reply == SF_CLOSED) return 0;
        if (reply < 0) return reply;
        sf_handle next = sf_json_get(reply, "next_run_at");
        due = -1;
        sf_json_i64(next, &due);
        sf_drop(next);
        sf_drop(reply);
        if (due < 0) return 0;

        sf_i64 now;
        while ((now = sf_now_unix_ms()) < due) {
          sf_handle event = sf_event_next(due - now);
          if (event == SF_CLOSED) return 0;
          sf_drop(event);
        }

        args = sf_json_object();
        number(args, "dedup_key", due);
        sf_handle content = sf_json_string("Reflection");
        sf_json_set(args, "content", content);
        sf_drop(content);
        reply = sf_host_call("agent.notify", args, 10000);
        sf_drop(args);
        if (reply == SF_CLOSED) return 0;
        sf_drop(reply);
      }
    }
    """
  end
end
