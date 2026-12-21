type YoutubeConfig = {
    EXPERIMENT_FLAGS: Record<string, unknown>;
} & Record<string, unknown>;
export type MinterCallback = (contentBinding: string) => string;
export type AsyncSnapshotFunc = (
    resolve: (snapshot: string) => void,
    arg: [unknown, undefined, SmuggleData["gaWpso"], undefined],
) => void;
export type ShutdownFunc = () => void;
export type SnapshotData =
    | {
          potato: 0;
          snapshot: string;
      }
    | {
          potato: 1;
          request: {
              challenge: string;
              engagementType: string;
              webResponse: string;
              returnIntegrityToken: true;
              context: unknown;
          };
      };
export type SmuggleData = {
    // host
    hsInfo: string;
    hError: typeof Error;

    hcbSnapshotResolve: (body: SnapshotData) => void;
    hcbSnapshotReject: (body: Error) => void;
    hcbMinterResolve: (cb: MinterCallback) => void;
    hcbMinterReject: (cb: Error) => void;
    hcbLog: (msg: string) => void;
    hbDoForceNoPotato: boolean;

    // guest
    goInfo: {
        ytcfg: YoutubeConfig;
        globalName: string;
        program: string;
    };
    gaWpso: ((it: Uint8Array) => (contentBinding: Uint8Array) => Uint8Array)[];
    gcbContinue: (this: SmuggleData, integrityToken: string) => Promise<void>;
    gcbShutdown: ShutdownFunc;
    gcbBg: (this: SmuggleData, challenge: string) => Promise<void>;
};
