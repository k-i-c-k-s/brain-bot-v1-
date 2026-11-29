# Brain Bot

Brain Bot is a Windows desktop app that lets you use ChatGPT and Gemini together. A local model breaks a request into tasks and shows you the plan. Once you approve it, the connected agents can work on independent tasks at the same time. You can also pick one provider in the sidebar for a direct reply.

## Install on Windows

1. Install Node.js 22 or newer. Brain Bot uses Microsoft Edge or Google Chrome for its desktop window. [Download Node.js](https://nodejs.org/en/download)
2. Download the project ZIP and choose **Extract All**. Open the extracted folder containing `Install Brain Bot.cmd`.
3. Double-click **Install Brain Bot.cmd**. Approve the Windows administrator prompt to copy the program files.
4. Open **Brain Bot** from your desktop or Start menu. To use a regular browser tab, double-click **Open in Browser.cmd** in the extracted folder.

## Set up the local planner

The sidebar calls the local planner **OLLM**. It uses Qwen through Ollama. Install and open [Ollama for Windows](https://ollama.com/download/windows), then run these two commands in PowerShell.

```powershell
ollama pull qwen3:4b-instruct
ollama list
```

Check that `qwen3:4b-instruct` appears in the list. Leave Ollama running while you use the planner.

## Connect your agents

Open **Settings → Add more AI agents**. Enable the agents you want Brain Bot to use. Each person connects their own accounts on their PC.

| Agent | How to connect |
| --- | --- |
| ChatGPT | Install the OpenAI Codex CLI. In the ChatGPT section, click **Sign in**, complete the browser sign-in, then click **Use signed-in account**. |
| Gemini | Install Google’s Antigravity CLI. In the Gemini section, click **Sign in**, complete Google sign-in, then click **Use signed-in account**. |
| Claude | Choose **Use Claude account manually** to copy a prompt to Claude and paste its reply back. For automatic replies, connect an Anthropic API key. |
| Additional providers | Select a provider, enter any required credentials, enter one supported model ID per line and click **Save provider**. |

The **Documents** tab has step-by-step CLI setup and sign-in help. The ChatGPT and Gemini sections also support API keys. Requests made with a key use the corresponding provider’s API quota and may incur charges.

## Try a shared task

1. Connect ChatGPT and Gemini and select **Settings → Sending → OLLM coordinator · split the work**.
2. Open **Chat → Workflow**. Try this prompt: *Build a revision pack on the water cycle. Include a one-page explanation and ten practice questions with answers.*
3. Read the assignments in the local plan. Choose **Yes, make it** to start or **Keep the plan** to save it for later.
4. Watch the progress strip to see which agents are working. Independent assignments can run together. A task that needs an earlier answer waits for it.

## Files, usage and privacy

- **Attachments.** Use **Attach files** to add a Word document, PowerPoint presentation, PDF with selectable text, or text file. Brain Bot extracts text on your PC. When a hosted agent handles the task, the request can include that text.
- **Chats and backups.** Use **+ Link folder** to choose where chats are saved. Under **Settings → Auto backup**, choose a named `.brainbot` file. Backups include saved conversations and preferences, so keep them out of public uploads.
- **Usage.** Open **Settings → Usage** to see request counts and token totals when providers report them. The **Live performance** panel in chat shows hardware and connection measurements.
- **Builds.** Use the **Build** preset to generate project files. The **Documents** tab explains which project types Brain Bot can package as a Windows MSI and which need a compiled executable first.

For more detail, see the [Windows setup and troubleshooting guide](START-HERE.txt) and the [routing guide](ROUTING-GUIDE.md).
