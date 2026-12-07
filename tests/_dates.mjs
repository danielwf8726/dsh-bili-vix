/** 测试用「锚点日」：相对今天算，避开周末（周末视频会被顺延到下一个交易日，写死日期会随真实时间过期） */
export function mockDay() {
  const d = new Date(Date.now() + 8 * 3600e3 - 3 * 86400e3)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}
