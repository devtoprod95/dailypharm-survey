// ─── 개발 모드(vite dev) 공통 정책 ─────────────────────────────
// dev 서버도 운영 Firebase·운영 GitHub 저장소를 쓰므로, dev 에서는 GitHub 저장소에 쓰지 않는다.
// (이미지 업로드/삭제 커밋이 운영 배포를 일으키기 때문)

export const IS_DEV = import.meta.env.DEV;

/** dev 에서 새로 고른 이미지 대신 저장하는 표시용 이미지. 로컬에 없는 이미지가 깨질 때도 이것으로 대체한다. */
export const DEV_IMAGE_PATH = "/assets/dev_image.svg";

/** dev 에서 이미지 주소를 화면용 src 로 (BASE_URL 포함) */
export const DEV_IMAGE_SRC = `${import.meta.env.BASE_URL}${DEV_IMAGE_PATH.replace(/^\//, "")}`;
