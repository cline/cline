import type { HistoryItem } from "@shared/HistoryItem"
import type { Meta, StoryObj } from "@storybook/react-vite"
import TaskHeader from "@/components/chat/task-header/TaskHeader"
import HistoryViewItem from "@/components/history/HistoryViewItem"
import { createStorybookDecorator } from "@/config/StorybookDecorator"

const meta: Meta = {
	title: "Views/Components/EditableTaskTitle",
	parameters: {
		layout: "padded",
		docs: {
			description: {
				component: "Renaming a task: from the task header and from a History row. The original prompt is never changed.",
			},
		},
	},
}

export default meta
type Story = StoryObj

const prompt = "Create a responsive navigation component for a React application"

const historyItem = (id: string, customTitle?: string): HistoryItem => ({
	id,
	ts: Date.now() - 3_600_000,
	task: prompt,
	customTitle,
	tokensIn: 2500,
	tokensOut: 1200,
	totalCost: 0.085,
	size: 120_000,
})

const header = (customTitle?: string, expandTaskHeader = false): Story => ({
	render: () => (
		<TaskHeader
			cacheReads={180}
			cacheWrites={350}
			doesModelSupportPromptCache
			onClose={() => {}}
			task={{ ts: Date.now(), type: "say", say: "task", text: prompt }}
			tokensIn={2500}
			tokensOut={1200}
			totalCost={0.085}
		/>
	),
	decorators: [createStorybookDecorator({ expandTaskHeader, currentTaskItem: historyItem("task-1", customTitle) })],
})

export const InTaskHeader: Story = header()
export const InTaskHeaderWithCustomTitle: Story = header("Navigation component")
export const InExpandedTaskHeader: Story = header("Navigation component", true)

export const InHistory: Story = {
	render: () => (
		<div>
			{[historyItem("task-2", "Navigation component"), historyItem("task-3")].map((item, index) => (
				<HistoryViewItem
					handleDeleteHistoryItem={() => {}}
					handleHistorySelect={() => {}}
					handleTaskTitleUpdate={() => {}}
					index={index}
					item={item}
					key={item.id}
					pendingFavoriteToggles={{}}
					selectedItems={[]}
					toggleFavorite={() => {}}
				/>
			))}
		</div>
	),
	decorators: [createStorybookDecorator()],
}
