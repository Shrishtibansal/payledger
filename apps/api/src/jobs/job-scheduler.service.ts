import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { setTimeout as sleep } from 'node:timers/promises';
import { DataSource } from 'typeorm';

export interface Job {
  name: string;
  intervalMs: number;
  /**
   * Periodic jobs that must not run twice at once across workers take a Postgres advisory lock
   * (Section 9). The webhook job does not need one: SKIP LOCKED already shares its work.
   */
  exclusive: boolean;
  /** Returns how much work it did; a full batch makes the loop run again without waiting. */
  run: () => Promise<number | void>;
  batchSize?: number;
}

/**
 * Runs background jobs in loops. Each loop waits for its run to finish before sleeping, so a
 * slow run never overlaps the next one. stop() lets in-flight runs finish (graceful shutdown).
 */
@Injectable()
export class JobScheduler implements OnApplicationShutdown {
  private readonly logger = new Logger('Jobs');
  private readonly jobs: Job[] = [];
  private loops: Promise<void>[] = [];
  private stopping = false;
  private abort = new AbortController();

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  register(job: Job): void {
    this.jobs.push(job);
  }

  get registered(): readonly Job[] {
    return this.jobs;
  }

  start(): void {
    if (this.loops.length > 0) return;
    this.stopping = false;
    this.abort = new AbortController();
    this.logger.log(
      `Starting ${this.jobs.length} jobs: ${this.jobs.map((j) => j.name).join(', ')}`,
    );
    this.loops = this.jobs.map((job) => this.loop(job));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.abort.abort();
    await Promise.all(this.loops);
    this.loops = [];
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  /** Runs one job once, respecting its advisory lock. Used by the loops and by tests. */
  async runJob(job: Job): Promise<number | void | 'skipped'> {
    if (!job.exclusive) return job.run();
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      // Session-level advisory lock, held on this dedicated connection while the job runs.
      const [{ locked }]: { locked: boolean }[] = await runner.query(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
        [`payledger:${job.name}`],
      );
      if (!locked) return 'skipped'; // another worker is running it right now
      try {
        return await job.run();
      } finally {
        await runner.query(`SELECT pg_advisory_unlock(hashtext($1))`, [`payledger:${job.name}`]);
      }
    } finally {
      await runner.release();
    }
  }

  private async loop(job: Job): Promise<void> {
    while (!this.stopping) {
      let fullBatch = false;
      try {
        const done = await this.runJob(job);
        fullBatch =
          typeof done === 'number' && job.batchSize !== undefined && done >= job.batchSize;
      } catch (err) {
        this.logger.error({ err, job: job.name }, 'Job run failed');
      }
      if (fullBatch) continue;
      try {
        await sleep(job.intervalMs, undefined, { signal: this.abort.signal });
      } catch {
        // aborted: stopping
      }
    }
  }
}
