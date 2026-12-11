import { clock, FOCUS_MS } from '../timer'

interface Props {
  left: number
  running: boolean
  toggle: () => void
  reset: () => void
}

export function TimerCard({ left, running, toggle, reset }: Props) {
  return <div className="timer-layout">
    <div>
      <div className="timer-clock" role="timer">{clock(left)}</div>
      <div className="timer-label" data-running={running}>
        {left === 0 ? '本轮专注已结束' : running ? '专注倒计时运行中' : '番茄专注 · 25 分钟'}
      </div>
    </div>
    <div className="timer-actions">
      <button className="pill-btn primary" onClick={toggle}>{running ? '暂停计时' : left === 0 || left === FOCUS_MS ? '开始计时' : '继续计时'}</button>
      <button className="pill-btn" onClick={reset}>重置 25:00</button>
    </div>
  </div>
}
