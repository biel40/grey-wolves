// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { DisposableBag } from '../../src/core/lifecycle.ts';

describe('DisposableBag', () => {
  it('removes listeners and runs teardown in reverse order, once', () => {
    const bag = new DisposableBag();
    const order: string[] = [];
    const onClick = vi.fn<() => void>();
    const button = document.createElement('button');
    bag.listen(button, 'click', onClick);
    bag.add(() => order.push('first'));
    bag.use({ dispose: () => order.push('second') });

    button.click();
    expect(onClick).toHaveBeenCalledOnce();

    bag.dispose();
    bag.dispose();
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(order).toEqual(['second', 'first']);
    expect(bag.disposed).toBe(true);
    expect(() => bag.add(() => {})).toThrow('after dispose');
  });

  it('keeps disposing when one callback throws and reports the errors', () => {
    const bag = new DisposableBag();
    const later = vi.fn<() => void>();
    bag.add(later);
    bag.add(() => {
      throw new Error('fail');
    });
    expect(() => bag.dispose()).toThrow(AggregateError);
    expect(later).toHaveBeenCalledOnce();
  });
});
