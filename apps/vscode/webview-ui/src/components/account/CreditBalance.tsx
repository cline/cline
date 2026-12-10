import { CLINE_CREDIT_PURCHASES_ENDED } from "@shared/cline-provider-stage"
import { VSCodeButton } from "@vscode/webview-ui-toolkit/react"
import { useClineProviderCapabilities } from "@/hooks/useClineProviderCapabilities"
import VSCodeButtonLink from "../common/VSCodeButtonLink"
import { StyledCreditDisplay } from "./StyledCreditDisplay"

type CreditBalanceProps = {
	balance: number | null
	fetchCreditBalance: () => void
	creditUrl: URL
	lastFetchTime: number
	isLoading: boolean
}

export const CreditBalance = ({ balance, fetchCreditBalance, creditUrl, lastFetchTime, isLoading }: CreditBalanceProps) => {
	const { canPurchase } = useClineProviderCapabilities()
	return (
		<div
			className="w-full flex flex-col items-center"
			title={`Last updated: ${new Date(lastFetchTime).toLocaleTimeString()}`}>
			<div className="text-sm text-(--vscode-descriptionForeground) mb-3 font-geist-mono font-light">CURRENT BALANCE</div>

			<div className="font-bold text-2xl mb-6 flex items-center gap-2">
				{balance === null ? <span>----</span> : <StyledCreditDisplay balance={balance} />}
				<VSCodeButton
					appearance="icon"
					className={`mt-1 ${isLoading ? "animate-spin" : ""}`}
					disabled={isLoading}
					onClick={fetchCreditBalance}>
					<span className="codicon codicon-refresh" />
				</VSCodeButton>
			</div>

			{canPurchase ? (
				<div className="w-full">
					<VSCodeButtonLink className="w-full" href={creditUrl.href}>
						Add Credits
					</VSCodeButtonLink>
				</div>
			) : (
				<p className="m-0 text-sm text-description">{CLINE_CREDIT_PURCHASES_ENDED}</p>
			)}
		</div>
	)
}
