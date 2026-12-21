"use strict";
import type {
    SmuggleData,
    AsyncSnapshotFunc,
    ShutdownFunc,
    YoutubeConfig,
} from "../types/shared";

declare global {
    var yt: { config_: YoutubeConfig };
}

// eslint-disable-next-line @typescript-eslint/no-unused-expressions -- node:vm returns the last expression
(function (this: SmuggleData) {
    this.goInfo = JSON.parse(this.hsInfo);
    globalThis.yt = { config_: this.goInfo.ytcfg };
    const handleErr = (e: any): Error => {
        if (e instanceof this.hError) return e;

        if (e instanceof Error) {
            const { message, name } = e;
            const err = new this.hError(message);
            err.name = name;
            return err;
        } else {
            return new this.hError("Unknown error from inside VM", {
                cause: e,
            });
        }
    };

    this.gcbBg = async function (this: SmuggleData, challenge: string) {
        const engagementType = "ENGAGEMENT_TYPE_INTEGRITY_GENERATION";
        let { potato } = globalThis.yt.config_.EXPERIMENT_FLAGS;
        if (potato && this.hbDoForceNoPotato) {
            this.hcbLog("secretly disabling potato");
            potato = 0;
        }
        const { globalName, program } = this.goInfo;
        try {
            const vm = (globalThis as any)[globalName];
            if (!vm) throw new this.hError("VM not found");
            if (!vm.a) throw new this.hError("VM init fn not found");
            const asnap = await new Promise<AsyncSnapshotFunc>((resolve) =>
                vm.a(
                    program,
                    (asnap: AsyncSnapshotFunc, shut: ShutdownFunc) => {
                        this.gcbShutdown = shut;
                        resolve(asnap);
                    },
                    true,
                    undefined,
                    function () {},
                    [[], []],
                ),
            );
            if (!asnap) throw new this.hError("asnap not found");
            this.gaWpso = [];
            const webResponse = await new Promise<string>((resolve) =>
                asnap(resolve, [
                    potato
                        ? {
                              c: challenge,
                              e: engagementType,
                          }
                        : undefined,
                    undefined,
                    this.gaWpso,
                    undefined,
                ]),
            );
            if (!this.gaWpso[0]) throw new this.hError("PMD getminter");
            this.hcbSnapshotResolve(
                potato
                    ? {
                          potato: 1,
                          request: {
                              challenge,
                              engagementType,
                              webResponse,
                              returnIntegrityToken: true,
                              context: window.yt.config_.INNERTUBE_CONTEXT,
                          },
                      }
                    : {
                          potato: 0,
                          snapshot: webResponse,
                      },
            );
        } catch (e) {
            return this.hcbSnapshotReject(handleErr(e));
        }
    };

    this.gcbContinue = async function (
        this: SmuggleData,
        integrityToken: string,
    ) {
        try {
            this.hcbLog(integrityToken);
            const hsIT = atob(
                integrityToken.replace(/-/g, "+").replace(/_/g, "/"),
            );
            const it = new Uint8Array(
                [...hsIT].map((char) => char.charCodeAt(0)),
            );

            const cb = this.gaWpso[0]!.call(null, it);
            if (!(cb instanceof Function)) throw new this.hError("APF func");
            this.hcbMinterResolve((contentBinding: string): string => {
                const raw = cb(new TextEncoder().encode(contentBinding));
                if (!raw) throw new this.hError("YNJ:Undefined");
                if (!(raw instanceof Uint8Array))
                    throw new this.hError("ODM:Invalid");
                return btoa(String.fromCharCode(...raw))
                    .replace(/\+/g, "-")
                    .replace(/\//g, "_");
            });
        } catch (e) {
            return this.hcbMinterReject(handleErr(e));
        }
    };
});
