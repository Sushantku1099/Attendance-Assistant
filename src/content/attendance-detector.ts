import { AttendanceState } from '../shared/types';

export class AttendanceDetector {
  static getActionButton(): HTMLButtonElement | null {
    const buttons = Array.from(document.querySelectorAll('button'));
    return buttons.find(b => {
      const text = b.textContent?.trim().toLowerCase() || '';
      for (let node: Element | null = b; node; node = node.parentElement) {
        const ancestorStyle = getComputedStyle(node);
        if (ancestorStyle.display === 'none' || ancestorStyle.visibility === 'hidden' || ancestorStyle.opacity === '0') return false;
      }
      const style = getComputedStyle(b);
      return !b.hidden && !b.closest('[hidden], [aria-hidden="true"]') && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && (text === 'punch in' || text === 'punch out');
    }) as HTMLButtonElement || null;
  }

  static detectState(): AttendanceState {
    const btn = this.getActionButton();
    if (!btn) return 'UNKNOWN';

    // Verify disabled state
    if (btn.disabled || 
        btn.hasAttribute('disabled') || 
        btn.classList.contains('disabled') || 
        btn.classList.contains('opacity-50') || 
        btn.classList.contains('pointer-events-none')) {
      return 'UNKNOWN';
    }

    const text = btn.textContent?.trim().toLowerCase() || '';
    if (text.includes('punch in')) return 'PUNCH_IN_AVAILABLE';
    if (text.includes('punch out')) return 'PUNCH_OUT_AVAILABLE';

    return 'UNKNOWN';
  }

  static performAction(expectedState: AttendanceState): boolean {
    const btn = this.getActionButton();
    if (!btn) return false;

    const currentState = this.detectState();
    if (currentState === expectedState) {
      // Use native click simulation instead of React internals
      btn.click();
      return true;
    }
    
    return false;
  }
}
