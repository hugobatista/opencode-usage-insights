/** Explanation and threshold copy shared by the line and native recommendation details. */
export type RuleDetail = {
  why: string
  action: string
  setting?: string | undefined
}

export const RULE_DETAIL: Record<string, RuleDetail> = {
  "long-context": {
    why: "the context sits above 300k tokens on a meaningful share of steps, so every request re-sends a large prompt and compaction is happening late.",
    action: "Set compaction.buffer lower so compaction triggers earlier.",
    setting: "compaction.buffer",
  },
  "shell-output": {
    why: "shell output is imported into the context and then re-read by later steps; trimming it reduces every subsequent prompt.",
    action: "Trim the output of tools with tool_output.max_bytes or tool_output.max_lines.",
    setting: "tool_output.max_bytes or tool_output.max_lines",
  },
  "subagent-reports": {
    why: "sub-agent final reports enter the parent context and are re-read by the steps that follow.",
    action: "Ask sub-agents for shorter final reports.",
  },
  "unused-skill": {
    why: "a skill catalog entry or activation is loaded repeatedly but accounts for very little of the re-read cost; the catalog itself is part of every request.",
    action: "Remove unused skills from the catalog or disable their auto-invocation.",
  },
  "heavy-start": {
    why: "new sessions of an agent start with a large fixed prompt because of the tools, instructions and skills it inherits.",
    action: "Review the tools and instructions that the agent inherits.",
  },
  "long-conversation": {
    why: "conversations kept open for more than 24 hours accumulate turns and re-read older context; a fresh conversation per task keeps each context smaller and the cache healthier.",
    action: "Start a new conversation for each task.",
  },
}
