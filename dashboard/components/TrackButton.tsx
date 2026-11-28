"use client";

import { useState, useTransition } from "react";
import { requestTrack } from "@/app/actions";

/** "+ Track it": queues the game for the next hourly run (the dashboard never calls Roblox). */
export function TrackButton({ id, queued: initiallyQueued = false }: { id: number; queued?: boolean }) {
  const [queued, setQueued] = useState(initiallyQueued);
  const [, start] = useTransition();
  if (queued) return <span className="badge b-flat">Queued: next hourly run</span>;
  return (
    <button type="button" className="btn btn-sm" onClick={() => { setQueued(true); start(() => requestTrack(id)); }}>
      + Track it
    </button>
  );
}
