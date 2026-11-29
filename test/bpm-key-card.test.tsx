import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BpmKeyCard } from '../src/popup/components/BpmKeyCard';

describe('BpmKeyCard', () => {
  it('показывает значения когда оба метрики готовы', () => {
    render(<BpmKeyCard bpm={126} keyCamelot="12A" bpmStatus="done" keyStatus="done" />);
    expect(screen.getByText('126')).toBeTruthy();
    expect(screen.getByText('12A')).toBeTruthy();
  });

  it('крутит спиннер только для анализируемой метрики', () => {
    render(<BpmKeyCard bpm={126} keyCamelot={null} bpmStatus="done" keyStatus="analyzing" />);
    expect(screen.getByText('126')).toBeTruthy();
    expect(screen.getAllByText('analyzing').length).toBe(1);
  });

  it('не оставляет спиннер при недоступности и показывает причину', () => {
    render(
      <BpmKeyCard
        bpm={null}
        keyCamelot={null}
        bpmStatus="unavailable"
        keyStatus="unavailable"
        reason="cross-origin-no-cors"
      />,
    );
    expect(screen.queryByText('analyzing')).toBeNull();
    expect(screen.getAllByText('Protected').length).toBe(2);
  });

  it('различает BPM и KEY статусы независимо', () => {
    render(
      <BpmKeyCard
        bpm={null}
        keyCamelot="8A"
        bpmStatus="analyzing"
        keyStatus="done"
        reason={null}
      />,
    );
    expect(screen.getByText('8A')).toBeTruthy();
    expect(screen.getAllByText('analyzing').length).toBe(1);
  });

  it('показывает причину таймаута вместо вечного ожидания', () => {
    render(
      <BpmKeyCard
        bpm={null}
        keyCamelot={null}
        bpmStatus="unavailable"
        keyStatus="unavailable"
        reason="analysis-timeout"
      />,
    );
    expect(screen.getAllByText('No result').length).toBe(2);
  });
});
