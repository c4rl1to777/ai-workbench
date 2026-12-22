# AI_WORKBENCH_MANIFEST {ai-workbench-manifest-0001}
> description: manifest wrapping ai-workbench.plan.ast.md as a single project-ref.
> type: manifest
> note: |
  Exists only because world.js requires manifest children to be
  type: project-ref. The ai-workbench project itself lives entirely inside
  aiwb.plan.ast.md (self-contained: no separate .state.ast.md).

## AI-workbench {proj-ref-aiwb}
> type: project-ref
> plan: aiwb.plan.ast.md
> name: aiwb
> description: Local AI Workbench.

