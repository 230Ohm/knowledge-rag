declare module "cloudflare:workers" {
  export interface WorkflowEvent<T> { payload: Readonly<T> }
  export interface WorkflowStep {
    do<T>(name: string, callback: () => Promise<T>): Promise<T>;
    do<T>(name: string, config: object, callback: () => Promise<T>): Promise<T>;
    sleep(name: string, duration: string): Promise<void>;
  }
  export abstract class WorkflowEntrypoint<Env, Params> {
    protected env: Env;
    abstract run(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<unknown>;
  }
}
