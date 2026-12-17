import {
  Cipher as CipherRCloneCryptPack,
  encryptedSize,
} from "@fyears/rclone-crypt";

import EncryptWorker from "./encryptRClone.worker";

interface RecvMsg {
  status: "ok" | "error";
  outputName?: string;
  outputContent?: ArrayBuffer;
  error?: unknown;
}

export const getSizeFromOrigToEnc = encryptedSize;

export class CipherRclone {
  readonly password: string;
  readonly cipher: CipherRCloneCryptPack;
  readonly workers: Worker[];
  init: boolean;
  workerIdx: number;
  constructor(password: string, workerNum: number) {
    this.password = password;
    this.init = false;
    this.workerIdx = 0;

    // console.debug("begin creating CipherRCloneCryptPack");
    this.cipher = new CipherRCloneCryptPack("base64");
    // console.debug("finish creating CipherRCloneCryptPack");

    // console.debug("begin creating EncryptWorker");
    this.workers = [];
    // A real Worker constructor is used by the plugin (esbuild inline-worker).
    // Under plain Node (CLI/tests) the worker module's runtime value is null
    // and `Worker` is undefined, so run the cipher in-process instead.
    const canUseWorker =
      typeof Worker !== "undefined" && typeof EncryptWorker === "function";
    if (canUseWorker) {
      for (let i = 0; i < workerNum; ++i) {
        this.workers.push(new EncryptWorker());
      }
    }

    // console.debug("finish creating EncryptWorker");
  }

  closeResources() {
    for (let i = 0; i < this.workers.length; ++i) {
      this.workers[i].terminate();
    }
  }

  async prepareByCallingWorker(): Promise<void> {
    if (this.init) {
      return;
    }
    // console.debug("begin prepareByCallingWorker");
    await this.cipher.key(this.password, "");
    // console.debug("finish getting key");
    if (this.workers.length === 0) {
      // No Worker environment: the main-thread cipher is ready after key().
      this.init = true;
      return;
    }

    const res: Promise<void>[] = [];
    for (let i = 0; i < this.workers.length; ++i) {
      res.push(
        new Promise((resolve, reject) => {
          const channel = new MessageChannel();

          channel.port2.onmessage = (event) => {
            // console.debug("main: receiving msg in prepare");
            const { status } = event.data as RecvMsg;
            if (status === "ok") {
              // console.debug("main: receiving init ok in prepare");
              this.init = true;
              resolve(); // return the class object itself
            } else {
              reject(new Error("error after prepareByCallingWorker"));
            }
          };

          channel.port2.onmessageerror = () => {
            // console.debug("main: receiving error in prepare");
            reject(
              new Error("worker onmessageerror in prepareByCallingWorker")
            );
          };

          // console.debug("main: before postMessage in prepare");
          this.workers[i].postMessage(
            {
              action: "prepare",
              dataKeyBuf: this.cipher.dataKey.buffer,
              nameKeyBuf: this.cipher.nameKey.buffer,
              nameTweakBuf: this.cipher.nameTweak.buffer,
            },
            [channel.port1 /* buffer no transfered because we need to copy */]
          );
        })
      );
    }
    await Promise.all(res);
  }

  async encryptNameByCallingWorker(inputName: string): Promise<string> {
    // console.debug("main: start encryptNameByCallingWorker");
    await this.prepareByCallingWorker();
    if (this.workers.length === 0) {
      return await this.cipher.encryptFileName(inputName);
    }
    // console.debug(
    //   "main: really start generate promise in encryptNameByCallingWorker"
    // );
    ++this.workerIdx;
    const whichWorker = this.workerIdx % this.workers.length;
    return await new Promise((resolve, reject) => {
      const channel = new MessageChannel();

      channel.port2.onmessage = (event) => {
        // console.debug("main: receiving msg in encryptNameByCallingWorker");
        const { outputName } = event.data as RecvMsg;
        if (outputName === undefined) {
          reject(
            new Error("unknown outputName after encryptNameByCallingWorker")
          );
        } else {
          resolve(outputName);
        }
      };

      channel.port2.onmessageerror = () => {
        // console.debug("main: receiving error in encryptNameByCallingWorker");
        reject(
          new Error("worker onmessageerror in encryptNameByCallingWorker")
        );
      };

      // console.debug("main: before postMessage in encryptNameByCallingWorker");
      this.workers[whichWorker].postMessage(
        {
          action: "encryptName",
          inputName: inputName,
        },
        [channel.port1]
      );
    });
  }

  async decryptNameByCallingWorker(inputName: string): Promise<string> {
    await this.prepareByCallingWorker();
    if (this.workers.length === 0) {
      return await this.cipher.decryptFileName(inputName);
    }
    ++this.workerIdx;
    const whichWorker = this.workerIdx % this.workers.length;
    return await new Promise((resolve, reject) => {
      const channel = new MessageChannel();

      channel.port2.onmessage = (event) => {
        // console.debug("main: receiving msg in decryptNameByCallingWorker");
        const { outputName, status } = event.data as RecvMsg;

        if (status === "error") {
          reject(new Error("error"));
        } else {
          if (outputName === undefined) {
            reject(
              new Error("unknown outputName after decryptNameByCallingWorker")
            );
          } else {
            resolve(outputName);
          }
        }
      };

      channel.port2.onmessageerror = () => {
        // console.debug("main: receiving error in decryptNameByCallingWorker");
        reject(
          new Error("worker onmessageerror in decryptNameByCallingWorker")
        );
      };

      // console.debug("main: before postMessage in decryptNameByCallingWorker");
      this.workers[whichWorker].postMessage(
        {
          action: "decryptName",
          inputName: inputName,
        },
        [channel.port1]
      );
    });
  }

  async encryptContentByCallingWorker(
    input: ArrayBuffer
  ): Promise<ArrayBuffer> {
    await this.prepareByCallingWorker();
    if (this.workers.length === 0) {
      const out = await this.cipher.encryptData(
        new Uint8Array(input),
        undefined
      );
      return out.buffer as ArrayBuffer;
    }
    ++this.workerIdx;
    const whichWorker = this.workerIdx % this.workers.length;
    return await new Promise((resolve, reject) => {
      const channel = new MessageChannel();

      channel.port2.onmessage = (event) => {
        // console.debug("main: receiving msg in encryptContentByCallingWorker");
        const { outputContent } = event.data as RecvMsg;
        if (outputContent === undefined) {
          reject(
            new Error(
              "unknown outputContent after encryptContentByCallingWorker"
            )
          );
        } else {
          resolve(outputContent);
        }
      };

      channel.port2.onmessageerror = () => {
        // console.debug("main: receiving error in encryptContentByCallingWorker");
        reject(
          new Error("worker onmessageerror in encryptContentByCallingWorker")
        );
      };

      // console.debug(
      //   "main: before postMessage in encryptContentByCallingWorker"
      // );
      this.workers[whichWorker].postMessage(
        {
          action: "encryptContent",
          inputContent: input,
        },
        [
          channel.port1,
          // input // the array buffer might be re-used later, so we CANNOT transfer here
        ]
      );
    });
  }

  async decryptContentByCallingWorker(
    input: ArrayBuffer
  ): Promise<ArrayBuffer> {
    await this.prepareByCallingWorker();
    if (this.workers.length === 0) {
      const out = await this.cipher.decryptData(new Uint8Array(input));
      return out.buffer as ArrayBuffer;
    }
    ++this.workerIdx;
    const whichWorker = this.workerIdx % this.workers.length;
    return await new Promise((resolve, reject) => {
      const channel = new MessageChannel();

      channel.port2.onmessage = (event) => {
        // console.debug("main: receiving msg in decryptContentByCallingWorker");
        const { outputContent, status } = event.data as RecvMsg;

        if (status === "error") {
          reject(new Error("error"));
        } else {
          if (outputContent === undefined) {
            reject(
              new Error(
                "unknown outputContent after decryptContentByCallingWorker"
              )
            );
          } else {
            resolve(outputContent);
          }
        }
      };

      channel.port2.onmessageerror = () => {
        // console.debug(
        //   "main: receiving onmessageerror in decryptContentByCallingWorker"
        // );
        reject(
          new Error("worker onmessageerror in decryptContentByCallingWorker")
        );
      };

      // console.debug(
      //   "main: before postMessage in decryptContentByCallingWorker"
      // );
      this.workers[whichWorker].postMessage(
        {
          action: "decryptContent",
          inputContent: input,
        },
        [
          channel.port1,
          input, // not transfer for safety
        ]
      );
    });
  }
}
