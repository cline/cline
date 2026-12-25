import {
	decodePasteBytes,
	type KeyEvent,
	type PasteEvent,
	stripAnsiSequences,
	type TextareaRenderable,
} from "@opentui/core";
import { useCallback, useRef } from "react";
import {
	readClipboardImageDataUrl,
	readImagePasteAttachment,
	readImmediateImagePasteAttachment,
} from "../utils/image-paste";
import { shouldCompactPastedText } from "../utils/pasted-snippets";

type PromptKeyBinding = {
	name: string;
	action: "submit" | "newline";
	ctrl?: boolean;
	shift?: boolean;
	meta?: boolean;
};

// Terminals speaking the Kitty keyboard protocol (e.g. Windows Terminal) can deliver
// Enter as an enhanced/numpad Enter (`kpenter`) or a line feed (`linefeed`) instead of a
// plain `return`; OpenTUI's Textarea defaults map both to a newline, so they have to be
// bound explicitly for Enter to submit and modified Enter to insert a newline.
export const INPUT_KEY_BINDINGS: PromptKeyBinding[] = [
	{ name: "return", action: "submit" },
	{ name: "return", shift: true, action: "newline" },
	{ name: "return", ctrl: true, action: "newline" },
	{ name: "return", meta: true, action: "newline" },
	{ name: "kpenter", action: "submit" },
	{ name: "kpenter", shift: true, action: "newline" },
	{ name: "kpenter", ctrl: true, action: "newline" },
	{ name: "kpenter", meta: true, action: "newline" },
	{ name: "linefeed", action: "submit" },
	{ name: "linefeed", shift: true, action: "newline" },
	{ name: "linefeed", ctrl: true, action: "newline" },
	{ name: "linefeed", meta: true, action: "newline" },
];

export type TextareaHandle = Pick<
	TextareaRenderable,
	| "plainText"
	| "onSubmit"
	| "focus"
	| "setText"
	| "insertText"
	| "cursorOffset"
	| "visualCursor"
	| "height"
	| "virtualLineCount"
	| "extmarks"
	| "getSelection"
>;

export interface InputBarProps {
	accent: string;
	ruleColor: string;
	inputForeground: string;
	inputPlaceholder: string;
	placeholder: string;
	initialValue: string;
	inputKey: number;
	onSubmit: () => void;
	onContentChange: (text: string) => void;
	onImagePaste?: (dataUrl: string) => string;
	onLargeTextPaste?: (text: string) => string;
	onVisualCursorChange?: (cursor: {
		visualCol: number;
		visualRow: number;
	}) => void;
	onFocusRequest?: () => void;
	textareaRef?: React.MutableRefObject<TextareaHandle | null>;
}

function readTextPaste(event: PasteEvent): string | null {
	if (
		event.metadata?.kind === "binary" ||
		event.metadata?.mimeType?.startsWith("image/")
	) {
		return null;
	}

	return stripAnsiSequences(decodePasteBytes(event.bytes));
}

export function InputBar(props: InputBarProps) {
	const {
		accent,
		ruleColor,
		inputForeground,
		inputPlaceholder,
		placeholder,
		initialValue,
		inputKey,
		onSubmit,
		onContentChange,
	} = props;
	const localRef = useRef<TextareaHandle | null>(null);
	const inputRef = props.textareaRef ?? localRef;

	const onSubmitRef = useRef(onSubmit);
	onSubmitRef.current = onSubmit;
	const onContentChangeRef = useRef(onContentChange);
	onContentChangeRef.current = onContentChange;
	const onImagePasteRef = useRef(props.onImagePaste);
	onImagePasteRef.current = props.onImagePaste;
	const onLargeTextPasteRef = useRef(props.onLargeTextPaste);
	onLargeTextPasteRef.current = props.onLargeTextPaste;
	const onVisualCursorChangeRef = useRef(props.onVisualCursorChange);
	onVisualCursorChangeRef.current = props.onVisualCursorChange;

	const emitVisualCursorChange = useCallback(() => {
		const cursor = inputRef.current?.visualCursor;
		if (!cursor) return;
		onVisualCursorChangeRef.current?.({
			visualCol: cursor.visualCol,
			visualRow: cursor.visualRow,
		});
	}, [inputRef]);

	const textareaRefCallback = useCallback(
		(node: unknown) => {
			const ta = node as TextareaHandle | null;
			inputRef.current = ta;
			if (ta) {
				ta.onSubmit = () => {
					onSubmitRef.current();
				};
				emitVisualCursorChange();
			}
		},
		[emitVisualCursorChange, inputRef],
	);

	const insertImageAttachment = useCallback(
		(dataUrl: string) => {
			const marker = onImagePasteRef.current?.(dataUrl);
			if (!marker) return;
			inputRef.current?.insertText(`${marker} `);
			queueMicrotask(() => {
				const text = inputRef.current?.plainText ?? "";
				onContentChangeRef.current(text);
			});
		},
		[inputRef],
	);

	const insertAtomicText = useCallback(
		(text: string) => {
			const ta = inputRef.current;
			if (!ta) return;

			const selection = ta.getSelection();
			const start = selection
				? Math.min(selection.start, selection.end)
				: ta.cursorOffset;
			ta.insertText(text);
			ta.extmarks.create({
				start,
				end: start + text.length,
				virtual: true,
			});
			queueMicrotask(() => {
				const plainText = inputRef.current?.plainText ?? "";
				onContentChangeRef.current(plainText);
			});
		},
		[inputRef],
	);

	const handlePaste = useCallback(
		(event: PasteEvent) => {
			if (onImagePasteRef.current) {
				const immediate = readImmediateImagePasteAttachment(event);
				if (immediate) {
					event.preventDefault();
					insertImageAttachment(immediate.dataUrl);
					return;
				}
			}

			const pastedText = readTextPaste(event);
			if (
				pastedText &&
				shouldCompactPastedText(pastedText) &&
				onLargeTextPasteRef.current
			) {
				const marker = onLargeTextPasteRef.current(pastedText);
				event.preventDefault();
				insertAtomicText(marker);
				return;
			}

			if (onImagePasteRef.current) {
				void readImagePasteAttachment(event).then((attachment) => {
					if (!attachment) return;
					event.preventDefault();
					insertImageAttachment(attachment.dataUrl);
				});
			}
		},
		[insertAtomicText, insertImageAttachment],
	);

	const handleKeyDown = useCallback(
		(event: KeyEvent) => {
			if (!event.ctrl || event.name !== "v" || !onImagePasteRef.current) {
				return;
			}

			void readClipboardImageDataUrl().then((dataUrl) => {
				if (!dataUrl) return;
				event.preventDefault();
				insertImageAttachment(dataUrl);
			});
		},
		[insertImageAttachment],
	);

	return (
		<box
			flexDirection="row"
			alignItems="flex-start"
			border={["top", "bottom"]}
			borderStyle="single"
			borderColor={ruleColor}
			onMouseDown={props.onFocusRequest}
		>
			<text fg={accent}>
				<strong>{"❯"}</strong>
			</text>
			<box flexGrow={1} paddingLeft={1}>
				<textarea
					key={inputKey}
					ref={textareaRefCallback as React.RefCallback<never>}
					initialValue={initialValue}
					onContentChange={() => {
						queueMicrotask(() => {
							const text = inputRef.current?.plainText ?? "";
							onContentChangeRef.current(text);
							emitVisualCursorChange();
						});
					}}
					onPaste={handlePaste}
					onKeyDown={(event: KeyEvent) => {
						handleKeyDown(event);
						queueMicrotask(() => {
							emitVisualCursorChange();
						});
					}}
					placeholder={placeholder}
					placeholderColor={inputPlaceholder}
					textColor={inputForeground}
					focusedTextColor={inputForeground}
					focused
					flexGrow={1}
					cursorColor={accent}
					minHeight={1}
					maxHeight={5}
					wrapMode="word"
					keyBindings={INPUT_KEY_BINDINGS}
				/>
			</box>
		</box>
	);
}
