import { EmptyRequest } from "@shared/proto/cline/common"
import { VSCodeLink } from "@vscode/webview-ui-toolkit/react"
import { PLATFORM_CONFIG } from "@/config/platform.config"
import { FileServiceClient } from "@/services/grpc-client"
import Section from "../Section"

interface AboutSectionProps {
	version: string
	extensionVariant?: "legacy" | "next"
	renderSectionHeader: (tabId: string) => JSX.Element | null
}

const VARIANT_LABELS: Record<"legacy" | "next", string> = {
	legacy: "Legacy",
	next: "Next",
}

const AboutSection = ({ version, extensionVariant, renderSectionHeader }: AboutSectionProps) => {
	return (
		<div>
			{renderSectionHeader("about")}
			<Section>
				<div className="flex px-4 flex-col gap-2">
					<h2 className="text-lg font-semibold">
						BF2B-DEV-AI v{version}
						{extensionVariant && (
							<span className="ml-2 text-sm font-normal text-description">
								({VARIANT_LABELS[extensionVariant]})
							</span>
						)}
					</h2>
					<p>
						BF2B-DEV-AI is an AI coding assistant that can use your CLI and editor to handle complex software development tasks
						step by step with tools to create and edit files, explore large projects, use the browser, and
						execute terminal commands with your permission.
					</p>

					<h3 className="text-md font-semibold">Community & Support</h3>
					<p>
						<VSCodeLink href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/discussions">Discussions</VSCodeLink>
						
					</p>

					<h3 className="text-md font-semibold">Development</h3>
					<p>
						<VSCodeLink href="https://github.com/bf2btrading-gif/BF2B-DEV-AI">GitHub</VSCodeLink>
						{" • "}
						<VSCodeLink href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/issues"> Issues</VSCodeLink>
						{" • "}
						<VSCodeLink href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/issues">
							{" "}
							Feature Requests
						</VSCodeLink>
					</p>

					<h3 className="text-md font-semibold">Resources</h3>
					<p>
						<VSCodeLink href="https://github.com/bf2btrading-gif/BF2B-DEV-AI/tree/bf2b-development/docs">Documentation</VSCodeLink>
						{" • "}
						<VSCodeLink href="https://github.com/bf2btrading-gif/BF2B-DEV-AI">https://cline.bot</VSCodeLink>
						{PLATFORM_CONFIG.supportsThirdPartyNotices && (
							<>
								{" • "}
								<VSCodeLink
									href="#"
									onClick={(e) => {
										e.preventDefault()
										FileServiceClient.openThirdPartyNotices(EmptyRequest.create()).catch(console.error)
									}}>
									Third-Party Notices
								</VSCodeLink>
							</>
						)}
					</p>
				</div>
			</Section>
		</div>
	)
}

export default AboutSection
