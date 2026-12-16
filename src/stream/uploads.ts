// A tile becomes eligible for selection only after its textures are submitted.
// GL command ordering guarantees a subsequent draw sees the uploads. No fences
// or readbacks on the rendering thread.
export type Upload = {
  bytes: number;
  priority: () => number | null;
  submit: () => void;
  discard: () => void;
};

export class UploadQueue {
  private jobs: (Upload & { queued: number })[] = [];
  bytes = 0;
  uploaded = 0;
  ms = 0;
  get length() {
    return this.jobs.length;
  }
  constructor(
    private budget = 2 * 1024 * 1024,
    private frameMs = 2,
  ) {}
  add(job: Upload) {
    this.jobs.push({ ...job, queued: performance.now() });
    this.bytes += job.bytes;
  }
  flush() {
    if (!this.jobs.length) return;
    const start = performance.now();
    const score = (a: Upload & { queued: number }) => (a.priority() ?? Infinity) + (start - a.queued) / 20;
    this.jobs.sort((a, b) => score(b) - score(a));
    let used = 0;
    while (this.jobs.length) {
      const job = this.jobs[0];
      const gone = job.priority() === null;
      if (!gone && used > 0 && (used + job.bytes > this.budget || performance.now() - start >= this.frameMs)) break;
      this.jobs.shift();
      this.bytes -= job.bytes;
      if (gone) job.discard();
      else {
        job.submit();
        used += job.bytes;
      }
    }
    this.uploaded += used;
    this.ms += performance.now() - start;
  }
  clear() {
    for (const job of this.jobs.splice(0)) job.discard();
    this.bytes = 0;
  }
}
