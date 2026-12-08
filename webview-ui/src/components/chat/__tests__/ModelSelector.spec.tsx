import { render, screen, fireEvent, act } from "@testing-library/react"

import { TooltipProvider } from "@/components/ui/tooltip"

import { ModelSelector } from "../ModelSelector"

vi.mock("@/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))

vi.mock("@/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@/utils/format", () => ({
	formatLargeNumber: (value: number) =>
		value >= 1e6 ? `${(value / 1e6).toFixed(1)}m` : `${(value / 1e3).toFixed(1)}k`,
}))

vi.mock("@/components/ui/hooks/useKitPilotPortal", () => ({ useKitPilotPortal: () => undefined }))

const models = [
	{ vendor: "copilot", family: "claude-opus-5.5", maxInputTokens: 200_000 },
	{ vendor: "copilot", family: "gpt-6-astra", maxInputTokens: 1_000_000 },
]

function sendModels() {
	act(() => {
		window.dispatchEvent(new MessageEvent("message", { data: { type: "vsCodeLmModels", vsCodeLmModels: models } }))
	})
}

describe("ModelSelector", () => {
	it("shows the context size in the list, but not on the selected model", () => {
		render(
			<TooltipProvider>
				<ModelSelector
					value={{ vendor: "copilot", family: "claude-opus-5.5" }}
					title="Model"
					onChange={() => {}}
				/>
			</TooltipProvider>,
		)
		sendModels()

		const trigger = screen.getByTestId("model-selector-trigger")
		expect(trigger).toHaveTextContent("claude-opus-5.5")
		expect(trigger).not.toHaveTextContent("200K")

		fireEvent.click(trigger)
		expect(screen.getByText("200K")).toBeInTheDocument()
		expect(screen.getByText("1M")).toBeInTheDocument()
	})
})
