import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { launchEvaluation, runEvaluation, save } from "./evaluation.ts";
import { purgeSuperseded, syncStep } from "./notion.ts";
import { seedSynthetic } from "./synthetic.ts";
import { handle } from "./http.ts";
import { Problem, type Env, type Job } from "./types.ts";

export class KnowledgeJobs extends WorkflowEntrypoint<Env, Job> {
  async run(event: WorkflowEvent<Job>, step: WorkflowStep) {
    const job = event.payload;
    if (job.type === "evaluate") {
      try { await runEvaluation(this.env, job.id, (name, action) => step.do(name, action)); }
      catch { await step.do("record evaluation failure", () => save(this.env, job.id, "failed", null, { outcome: "workflow_failed" }).then(() => true)); }
      return { id: job.id };
    }
    let published = false;
    try {
      if (job.source === "synthetic") {
        await step.do("activate synthetic corpus", async () => {
          await seedSynthetic(this.env);
          await this.env.DB.prepare("UPDATE sync_runs SET state='completed',pages=15,updated_at=? WHERE id=?").bind(Date.now(), job.id).run();
          return true;
        });
        published = true;
      } else {
        for (let sequence = 0; sequence < 501 && !published; sequence += 1) {
          let finishedStep = false;
          for (let attempt = 0; attempt < 4 && !finishedStep; attempt += 1) {
            const result = await step.do(`notion ${sequence} attempt ${attempt}`, { retries: { limit: 0, delay: "1 second" } }, async () => {
              try {
                const outcome = await syncStep(this.env, job.id, sequence);
                return { ...outcome, retry: 0 };
              } catch (error) {
                if (error instanceof Problem && error.retryAfter) return { done: false, retry: error.retryAfter };
                if (error instanceof Problem && error.status >= 500) return { done: false, retry: 2 ** attempt };
                throw error;
              }
            });
            if (result.retry) await step.sleep(`notion backoff ${sequence} attempt ${attempt}`, result.retry + " seconds");
            else {
              published = result.done;
              finishedStep = true;
            }
          }
          if (!finishedStep) throw new Problem(503, "sync_retry_limit");
        }
        if (!published) throw new Problem(422, "sync_step_limit");
        for (let batch = 0; batch < 400; batch += 1) {
          const removed = await step.do("purge obsolete snapshot batch " + batch, () => purgeSuperseded(this.env));
          if (removed < 100) break;
        }
      }
    } catch (error) {
      if (!published) await step.do("record sync failure", async () => {
        await this.env.DB.prepare("UPDATE sync_runs SET state='failed',reason=?,updated_at=? WHERE id=? AND state='running'")
          .bind(error instanceof Problem ? error.code : "sync_failed", Date.now(), job.id).run();
        return true;
      });
    }
    if (published) await step.do("evaluate published corpus", () => launchEvaluation(this.env));
    return { id: job.id, published };
  }
}

export default { fetch: handle };
