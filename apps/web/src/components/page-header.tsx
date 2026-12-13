export function PageHeader({
    title,
    description,
    children,
}: {
    title: string;
    description: string;
    children?: React.ReactNode;
}) {
    return (
        <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
                <h1 className="font-display text-2xl font-bold tracking-tight">{title}</h1>
                <p className="mt-1 text-sm text-muted">{description}</p>
            </div>
            {children}
        </div>
    );
}
