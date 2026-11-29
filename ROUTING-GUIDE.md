# Choosing between ChatGPT and Gemini in Brain Bot

Select **Route** for a task with distinct deliverables. Brain Bot shows the assignment, reason, dependencies and output of each step. Compare remains available when you want both models to answer the same question.

## Example using your own hardware

Try “Extract the hardware constraints from these notes, then recommend the first upgrade for local AI. I have a Ryzen 5 5600G, 16 GB DDR4, a 12 GB RTX 3060 and £150 to spend.”

One sensible split is for Gemini to extract the CPU, system memory, GPU memory and budget. The next step gives ChatGPT those facts and asks which constraint matters for the intended model. A good answer distinguishes GPU memory from system memory, preserves the budget and asks about model size if that changes the decision. Brain Bot works on the supplied text. Give it current prices if the decision depends on them.

## How Brain Bot assigns work

| Subtask | Starting assignment | What to check |
| --- | --- | --- |
| Extract fields or summarise notes | Gemini, especially a selected Flash model. A selected ChatGPT Luna can take this role when Gemini Flash is not selected. | Check every number and qualification against the source. |
| Debug code or compare engineering decisions | OpenAI. A selected Gemini reasoning model can take this work when ChatGPT is set to Luna. | For code, run a known failing case yourself. For a recommendation, check the constraints and calculations. |
| Turn intermediate findings into the requested deliverable | ChatGPT for a writing step. The final step can go to either provider according to its task type. | Check coverage, format and any new claims. |
| Review an earlier result | The other provider from the first prerequisite. | Ask it to identify a specific error or missing condition. Agreement alone gives little evidence. |

These are starting assignments informed by model documentation. Model names, reasoning settings, and your actual questions can change which choice performs best.

When Claude is enabled in Settings, Automatic routing can assign it writing and review. Account mode uses a copy-and-paste handoff for each assigned step. An Anthropic API connection uses the Claude model selected in Settings.

## Request budget

Every Workflow request starts with OLLM. Qwen creates a local plan or a section outline for a long draft. Click **Yes, make it** or reply **yes** to start the approved work. Choose **Keep the plan** to save just the plan. A planning failure stops the workflow before hosted inference. The OLLM tab also offers approval when asked to plan. Work approved there uses the local model.

For writing requests with a stated target of 2,000 to 32,000 words, Automatic routing requests an outline and drafts one section per call. A 10,000-word target uses one outline and 13 section requests. Brain Bot saves each completed section to the chat, joins the sections locally, and displays the actual word count. This works with ChatGPT, Gemini or Claude connected. Local Qwen in Ollama creates the outline. When ChatGPT and Gemini are enabled, independent sections can be drafted in parallel. Claude manual mode asks you to paste each assigned reply. An Anthropic API key automates those steps.

## What the research supports

- Anthropic describes task chains when later work needs an earlier result, parallel workers for independent questions and routing for recognisable task categories. Extra steps trade speed and simplicity for potential gains. [Building effective agents](https://www.anthropic.com/research/building-effective-agents)
- RouteLLM trained routers on preferences and measured the quality and cost of their decisions. Its benchmark results apply to the studied models and workloads. Brain Bot uses explicit rules, so its accuracy needs its own check. [Ong and colleagues, RouteLLM](https://arxiv.org/abs/2406.18665)
- OpenAI describes Sol for coding and writing, Astra for demanding analysis and Luna for bounded tasks. These are comparisons within OpenAI's product range. [OpenAI model selection](https://learn.chatgpt.com/docs/model-selection)

## Finding which model works better for you

Start with five real examples per task type. In Compare, give both models exactly the same text. For extraction, count correct fields and invented values. For code, apply the same tests to both snippets. For writing, check required facts, word limit and audience before judging style. Hide the provider names while scoring if possible, and allow ties. Use held-out examples to see whether a preference repeats. Record the model IDs, time taken and requests alongside quality. Compare a routed result against a single-model answer on the entire task as well. A split is worthwhile when the end result improves enough to justify the extra calls. [Evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices)
