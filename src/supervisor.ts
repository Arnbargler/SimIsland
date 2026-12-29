import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads';
import { identify } from './build.js';
import { scenario, type World } from './world.js';

interface Options {
  host: string;
  port: number;
  navDelay: number;
  onFailure?: (error: Error) => void;
}

export async function startServer({ host, port, navDelay, onFailure }: Options) {
  const workers: Worker[] = [];
  let stopping = false;
  let running = false;
  let rejectStartup: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => { rejectStartup = reject; });

  async function close() {
    stopping = true;
    await Promise.all(workers.map(worker => worker.terminate()));
  }

  function spawn(name: string, workerData = {}, transferList: MessagePort[] = []) {
    const url = new URL(`./workers/${name}.js`, import.meta.url);
    const worker = new Worker(url, { workerData, transferList, name });
    workers.push(worker);
    const fail = (cause: unknown) => {
      if (stopping) return;
      const error = new Error(`${name} worker failed: ${cause}`, { cause });
      if (running) {
        void close();
        (onFailure ?? console.error)(error);
      } else rejectStartup(error);
    };
    worker.on('error', fail);
    worker.on('exit', code => fail(`exit ${code}`));
    return worker;
  }

  function firstMessage<T>(worker: Worker) {
    return Promise.race([failed, new Promise<T>(resolve => worker.once('message', resolve))]);
  }

  try {
    const info = identify();
    const generation = spawn('generation');
    generation.postMessage(scenario);
    const { world, generationMs } = await firstMessage<{ world: World; generationMs: number }>(generation);

    const nav = new MessageChannel();
    const net = new MessageChannel();
    spawn('navigation', { world, navDelay, sim: nav.port1 }, [nav.port1]);
    const simulation = spawn('simulation', {
      scenario, info, world, generationMs, nav: nav.port2, net: net.port1,
    }, [nav.port2, net.port1]);
    await firstMessage(simulation);
    const network = spawn('network', { host, port, sim: net.port2 }, [net.port2]);
    const address = await firstMessage<{ port: number }>(network);
    running = true;
    return { port: address.port, world, scenario, info, close };
  } catch (error) {
    await close();
    throw error;
  }
}
