import { HTMLAttributes } from "react"

import { cn } from "@/lib/utils"

type SectionProps = HTMLAttributes<HTMLDivElement>

export const Section = ({ className, ...props }: SectionProps) => (
	<div className={cn("kitpilot-settings-card flex flex-col gap-4 mx-5 my-3 px-4 py-4", className)} {...props} />
)
