import { Empty, StringRequest } from "@shared/proto/cline/common"
import * as vscode from "vscode"

const CLINE_OUTPUT_CHANNEL = vscode.window.createOutputChannel("Cline")

// Set once the channel is disposed (with the extension's subscriptions on deactivation) or an append fails.
// Logging continues while deactivate() runs, and an append to a closed channel throws "Channel has been closed".
// That error used to reach Logger again through the host bridge client, which logs failed requests, and the
// two fed each other on the microtask queue: the extension host never exited and its memory kept growing.
let channelClosed = false

// Appends a log message to all Cline output channels.
export async function debugLog(request: StringRequest): Promise<Empty> {
	if (!channelClosed) {
		try {
			CLINE_OUTPUT_CHANNEL.appendLine(request.value)
		} catch {
			channelClosed = true
		}
	}
	return Empty.create({})
}

// Register the Cline output channel within the VSCode extension context.
export function registerClineOutputChannel(context: vscode.ExtensionContext): vscode.OutputChannel {
	context.subscriptions.push({
		dispose: () => {
			channelClosed = true
			CLINE_OUTPUT_CHANNEL.dispose()
		},
	})
	return CLINE_OUTPUT_CHANNEL
}
