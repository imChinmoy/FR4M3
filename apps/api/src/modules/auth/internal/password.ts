import argon2 from "argon2";

export interface PasswordHasherOptions {
  memoryCost?: number;
  timeCost?: number;
  parallelism?: number;
}

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(hash: string, plain: string): Promise<boolean>;
  /** Burns comparable CPU time when a login email does not exist. */
  verifyDummy(plain: string): Promise<void>;
}

export function createPasswordHasher(options?: PasswordHasherOptions): PasswordHasher {
  const hashOptions: argon2.Options = {
    type: argon2.argon2id,
    memoryCost: options?.memoryCost ?? 65_536, // 64 MiB (OWASP baseline)
    timeCost: options?.timeCost ?? 3,
    parallelism: options?.parallelism ?? 4,
  };

  let dummyHashPromise: Promise<string> | undefined;

  function getDummyHash(): Promise<string> {
    if (!dummyHashPromise) {
      dummyHashPromise = argon2.hash("fr4m3-timing-equalization-dummy-value", hashOptions);
    }
    return dummyHashPromise;
  }

  return {
    hash(plain: string): Promise<string> {
      return argon2.hash(plain, hashOptions);
    },
    async verify(hash: string, plain: string): Promise<boolean> {
      try {
        return await argon2.verify(hash, plain);
      } catch {
        return false;
      }
    },
    async verifyDummy(plain: string): Promise<void> {
      const dummy = await getDummyHash();
      try {
        await argon2.verify(dummy, plain);
      } catch {
        // intentionally ignored
      }
    },
  };
}
