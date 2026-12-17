'use client';

import { useState } from 'react';

// A name with a Rename button that turns it into a small form.
// onSave answers whether it worked; the form stays open if it did not.
export function EditableName({ name, onSave }: { name: string; onSave: (name: string) => Promise<boolean> }) {
    const [draft, setDraft] = useState<string | null>(null);

    if (draft === null) {
        return (
            <span className="flex min-w-0 items-baseline gap-3">
                <h2 className="break-words">{name}</h2>
                <button onClick={() => setDraft(name)} className="text-link text-xs">Rename</button>
            </span>
        );
    }

    return (
        <form
            onSubmit={async (e) => {
                e.preventDefault();
                if (await onSave(draft)) setDraft(null);
            }}
            className="flex min-w-0 flex-wrap items-center gap-2"
        >
            <input
                autoFocus
                required
                aria-label="New name"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="field min-w-0 py-1 font-normal"
            />
            <button className="text-link text-xs">Save</button>
            <button type="button" onClick={() => setDraft(null)} className="text-xs font-medium text-muted hover:underline">
                Cancel
            </button>
        </form>
    );
}
