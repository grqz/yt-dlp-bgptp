type YoutubeConfig = Record<string, unknown>;
export type MinterCallback = (contentBinding: string) => string;
export type AsyncSnapshotFunc = (
    resolve: (snapshot: string) => void,
    arg: [undefined, undefined, SmuggleData["gaWpso"], undefined],
) => void;
export type ShutdownFunc = () => void;
export type SmuggleData = {
    // host
    hsInfo: string;
    hError: typeof Error;

    hcbSnapshotResolve: (body: string) => void;
    hcbSnapshotReject: (body: Error) => void;
    hcbMinterResolve: (cb: MinterCallback) => void;
    hcbMinterReject: (cb: Error) => void;

    // guest
    goInfo: {
        ytcfg: YoutubeConfig;
        globalName: string;
        program: string;
    };
    gaWpso: ((it: Uint8Array) => (contentBinding: Uint8Array) => Uint8Array)[];
    gcbContinue: (this: SmuggleData, hsIT: string) => Promise<void>;
    gcbShutdown: ShutdownFunc;
    gcbBg: (this: SmuggleData) => Promise<void>;
};
