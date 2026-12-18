// Runs tasks one at a time per key (here: per conversation), while different keys run in parallel.
// Without this, two quick messages would both build their context before the first reply is saved.
export class KeyedQueue {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    // Start after the previous task, whether it succeeded or failed
    const result = previous.then(task, task);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    // Forget the key when nothing else is waiting (keeps the map small)
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  // Number of keys with work in progress (for tests and diagnostics)
  get activeKeys(): number {
    return this.tails.size;
  }
}
