/**
 * 응답을 보낸 뒤 비동기로 기록되는 로그(`void this.logAttempt(...)`, `void this.auditLog.record(...)`)가
 * `atLeast`건 이상 쌓일 때까지 200ms 간격으로 다시 센다. 개수 판정 자체는 호출한 테스트의 기존
 * 단정문이 그대로 하며, 이 함수는 기록 타이밍 차이만 흡수한다(느린 CI 러너에서 실제로 누락 재현).
 *
 * @param count - 현재 로그 건수를 돌려주는 함수
 * @param atLeast - 기다릴 최소 건수
 * @param timeoutMs - 이 시간 안에 안 쌓이면 타이밍이 아니라 기록 실패로 보고 예외
 * @author trisakion
 */
export async function waitForLogCount(
  count: () => Promise<number>,
  atLeast: number,
  timeoutMs = 10000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = await count();
  while (last < atLeast) {
    if (Date.now() > deadline) {
      throw new Error(
        `로그 ${atLeast}건을 기다렸지만 ${timeoutMs}ms 안에 쌓이지 않았습니다(마지막 값=${last})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    last = await count();
  }
}
