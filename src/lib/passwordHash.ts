// ─── 건의함 비밀글 비밀번호 해시 ─────────────────────────────
// 원본: feature_requests/{id} 의 password_salt + password_hash. 비밀번호 평문은 어디에도 저장하지 않으므로
// Firebase 콘솔에서도 비밀번호를 알 수 없다.
// 해시 = "pbkdf2$" + PBKDF2-SHA256(password, salt, 200,000회). 글마다 salt 가 달라 같은 비밀번호도 해시가 다르고,
// 반복 횟수가 많아 해시를 본 사람이 비밀번호를 대입해 맞춰 보기 어렵다.
// (접두사가 없는 해시는 초기 버전의 SHA-256(salt:password) 이며 검증만 지원한다.)

const PBKDF2_PREFIX     = "pbkdf2$";
const PBKDF2_ITERATIONS = 200_000;

const toHex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");

export function createSalt(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
}

export async function hashPassword(salt: string, password: string): Promise<string> {
  const enc  = new TextEncoder();
  const key  = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS },
    key,
    256
  );
  return PBKDF2_PREFIX + toHex(bits);
}

async function legacySha256(salt: string, password: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${password}`)));
}

/** 비밀번호가 맞으면 true. 해시가 없는 글(예전 글)은 비밀글이 아니라 호출하지 않는다. (페이지의 canView 참고) */
export async function verifyPassword(
  salt: string | undefined,
  hash: string | undefined,
  password: string
): Promise<boolean> {
  if (!salt || !hash) return false;
  const computed = hash.startsWith(PBKDF2_PREFIX) ? await hashPassword(salt, password) : await legacySha256(salt, password);
  return computed === hash;
}
