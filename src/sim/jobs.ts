// Periodic jobs run from the frame loop instead of timers. At most one job
// runs per frame (the most overdue), so periodic work never piles onto one
// frame, and it always lands between renders rather than mid-frame.

type Job = { every: number; next: number; run: () => void };

export class Jobs {
  private list: Job[] = [];

  /** Run fn about every ms milliseconds; the first run comes within one
   *  period (phase spread so jobs added together don't line up). Returns a remover. */
  every(ms: number, run: () => void, nowMs = performance.now(), phase = Math.random()) {
    const job = { every: ms, next: nowMs + ms * phase, run };
    this.list.push(job);
    return () => { this.list = this.list.filter((j) => j !== job); };
  }

  /** Run the most overdue job, if any is due. Call once per frame. True if one ran. */
  tick(nowMs: number): boolean {
    let due: Job | null = null;
    for (const j of this.list) if (j.next <= nowMs && (!due || j.next < due.next)) due = j;
    if (!due) return false;
    due.next = nowMs + due.every;
    due.run();
    return true;
  }
}
