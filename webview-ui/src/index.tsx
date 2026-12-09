import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import App from "./App"
import "../node_modules/@vscode/codicons/dist/codicon.css"

import { getHighlighter } from "./utils/highlighter"

// The styles use the platform for font details, for example the weight of
// the placeholder text on Windows.
document.documentElement.dataset.os = /Windows/i.test(navigator.userAgent)
	? "windows"
	: /Mac/i.test(navigator.userAgent)
		? "mac"
		: "linux"

// Initialize Shiki early to hide initialization latency (async)
getHighlighter().catch((error: Error) => console.error("Failed to initialize Shiki highlighter:", error))

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<App />
	</StrictMode>,
)
