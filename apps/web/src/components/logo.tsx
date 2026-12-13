// Three offset bars, like the steps of a trace
export function Logo() {
    return (
        <span className="flex items-center gap-2.5 font-display text-[19px] font-bold text-ink">
            <span aria-hidden className="relative block h-[18px] w-[22px]">
                <i className="absolute left-0 top-0 h-1 w-3.5 rounded-[1px] bg-brand" />
                <i className="absolute left-[5px] top-[7px] h-1 w-[9px] rounded-[1px] bg-brand" />
                <i className="absolute left-[9px] top-[14px] h-1 w-[13px] rounded-[1px] bg-brand" />
            </span>
            TraceLens
        </span>
    );
}
