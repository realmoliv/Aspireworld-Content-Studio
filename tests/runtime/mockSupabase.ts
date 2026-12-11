export interface MockPostgresListener {
  event: string;
  table: string;
  filter?: string;
  callback: (payload: { new?: unknown; old?: unknown }) => void;
}

export interface MockPresenceListener {
  event: string;
  callback: () => void;
}

export class MockRealtimeChannel {
  readonly name: string;
  readonly options: unknown;
  postgresListeners: MockPostgresListener[] = [];
  presenceListeners: MockPresenceListener[] = [];
  statusCallback: ((status: string) => void | Promise<void>) | null = null;
  trackedPayloads: unknown[] = [];
  untrackCalls = 0;
  removed = false;
  private currentPresenceState: Record<string, unknown[]> = {};

  constructor(name: string, options?: unknown) {
    this.name = name;
    this.options = options;
  }

  on(
    type: string,
    opts: { event?: string; table?: string; filter?: string },
    callback: (payload?: any) => void
  ) {
    if (type === 'postgres_changes') {
      this.postgresListeners.push({
        event: opts.event ?? '*',
        table: opts.table ?? '',
        filter: opts.filter,
        callback,
      });
    } else if (type === 'presence') {
      this.presenceListeners.push({
        event: opts.event ?? 'sync',
        callback,
      });
    }
    return this;
  }

  subscribe(callback?: (status: string) => void | Promise<void>) {
    this.statusCallback = callback ?? null;
    return this;
  }

  async track(payload: unknown) {
    this.trackedPayloads.push(payload);
    return 'ok';
  }

  async untrack() {
    this.untrackCalls += 1;
    return 'ok';
  }

  presenceState() {
    return this.currentPresenceState;
  }

  async emitStatus(status: string) {
    if (this.statusCallback) {
      await this.statusCallback(status);
    }
  }

  emitPostgres(table: string, event: 'INSERT' | 'UPDATE' | 'DELETE', payload: { new?: unknown; old?: unknown }) {
    for (const listener of this.postgresListeners) {
      if (listener.table !== table) continue;
      if (listener.event !== '*' && listener.event !== event) continue;
      listener.callback(payload);
    }
  }

  emitPresence(event: 'sync' | 'join' | 'leave', state: Record<string, unknown[]>) {
    this.currentPresenceState = state;
    for (const listener of this.presenceListeners) {
      if (listener.event === event) {
        listener.callback();
      }
    }
  }
}

export interface MockQueryResult {
  data?: unknown;
  error?: unknown;
  count?: number | null;
}

export type MockFromHandler = (
  table: string,
  state: {
    selectCols?: string;
    selectOpts?: unknown;
    eqs: Array<[string, unknown]>;
    ins: Array<[string, unknown[]]>;
    containsList: Array<[string, unknown[]]>;
    ors: string[];
    orders: Array<{ col: string; ascending?: boolean }>;
    limitCount?: number;
    updatePatch?: unknown;
    insertPayload?: unknown;
    isSingle?: boolean;
  }
) => Promise<MockQueryResult> | MockQueryResult;

export function createMockSupabase(options?: {
  fromHandler?: MockFromHandler;
  rpcHandler?: (fn: string, args?: Record<string, unknown>) => Promise<MockQueryResult> | MockQueryResult;
}) {
  const channels: MockRealtimeChannel[] = [];
  const removedChannels: MockRealtimeChannel[] = [];

  const defaultFromHandler: MockFromHandler = async () => ({ data: [], error: null, count: 0 });
  const fromHandler = options?.fromHandler ?? defaultFromHandler;

  return {
    channels,
    removedChannels,
    channel(name: string, opts?: unknown) {
      const ch = new MockRealtimeChannel(name, opts);
      channels.push(ch);
      return ch;
    },
    async removeChannel(ch: MockRealtimeChannel) {
      ch.removed = true;
      removedChannels.push(ch);
      return 'ok';
    },
    from(table: string) {
      const state: Parameters<MockFromHandler>[1] = {
        eqs: [],
        ins: [],
        containsList: [],
        ors: [],
        orders: [],
      };
      const builder: any = {
        select(cols?: string, opts?: unknown) {
          state.selectCols = cols;
          state.selectOpts = opts;
          return builder;
        },
        update(patch: unknown) {
          state.updatePatch = patch;
          return builder;
        },
        insert(payload: unknown) {
          state.insertPayload = payload;
          return builder;
        },
        eq(col: string, val: unknown) {
          state.eqs.push([col, val]);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          state.ins.push([col, vals]);
          return builder;
        },
        contains(col: string, vals: unknown[]) {
          state.containsList.push([col, vals]);
          return builder;
        },
        single() {
          state.isSingle = true;
          return builder;
        },
        or(expr: string) {
          state.ors.push(expr);
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          state.orders.push({ col, ascending: opts?.ascending });
          return builder;
        },
        limit(count: number) {
          state.limitCount = count;
          return builder;
        },
        then(resolve: (val: MockQueryResult) => void, reject?: (err: unknown) => void) {
          return Promise.resolve(fromHandler(table, state)).then(resolve, reject);
        },
      };
      return builder;
    },
    async rpc(fn: string, args?: Record<string, unknown>) {
      if (options?.rpcHandler) {
        return options.rpcHandler(fn, args);
      }
      return { data: null, error: null };
    },
  };
}
