import type { Trace, Tracer } from "../plugins/types.js";

const noopTrace: Trace = {
  span: (_name, fn) => fn(),
  generation: () => {},
  end: async () => {},
};

export const noopTracer: Tracer = {
  name: "none",
  startTrace: async () => noopTrace,
};
