import { CalendarDetector } from '../src/content/calendar-detector';
import { AttendanceDetector } from '../src/content/attendance-detector';
import { DateUtils } from '../src/shared/date-utils';

describe('Detectors', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  describe('CalendarDetector - Date Parsing', () => {
    it('parses exactly matching date from dashboard', () => {
      document.body.innerHTML = `
        <h3 class="font-semibold text-foreground">Today — Saturday, September 19</h3>
        <h2 class="text-lg font-semibold text-foreground">September 2026</h2>
      `;
      expect(CalendarDetector.getTodayFromDashboard()).toBe('2026-09-19');
    });

    it('parses alternative valid date', () => {
      document.body.innerHTML = `
        <h3 class="font-semibold text-foreground">Today — Monday, September 21</h3>
        <h2 class="text-lg font-semibold text-foreground">September 2026</h2>
      `;
      expect(CalendarDetector.getTodayFromDashboard()).toBe('2026-09-21');
    });

    it('returns null on missing Today heading', () => {
      document.body.innerHTML = `
        <h2 class="text-lg font-semibold text-foreground">September 2026</h2>
      `;
      expect(CalendarDetector.getTodayFromDashboard()).toBeNull();
    });

    it('returns null on malformed Today heading', () => {
      document.body.innerHTML = `
        <h3 class="font-semibold text-foreground">Today is something else entirely</h3>
        <h2 class="text-lg font-semibold text-foreground">September 2026</h2>
      `;
      expect(CalendarDetector.getTodayFromDashboard()).toBeNull();
    });

    it('returns null on month mismatch', () => {
      document.body.innerHTML = `
        <h3 class="font-semibold text-foreground">Today — Saturday, August 19</h3>
        <h2 class="text-lg font-semibold text-foreground">September 2026</h2>
      `;
      expect(CalendarDetector.getTodayFromDashboard()).toBeNull();
    });
  });

  describe('CalendarDetector - Cell Mapping', () => {
    it('1. detects a working day', () => {
      document.body.innerHTML = `
        <h3>Today — Sunday, September 20</h3>
        <h2>September 2026</h2>
        <button><span class="text-lg">1</span></button>
        <button><span class="text-lg">20</span></button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('WORKING_DAY');
    });

    it('2. detects a holiday', () => {
      document.body.innerHTML = `
        <h3>Today — Friday, September 4</h3>
        <h2>September 2026</h2>
        <button><span class="text-lg">1</span></button>
        <button class="bg-status-holiday/15">
          <span class="text-lg">4</span>
          <span>Holiday</span>
        </button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('HOLIDAY');
    });

    it('3. detects a website leave', () => {
      document.body.innerHTML = `
        <h3>Today — Tuesday, September 15</h3>
        <h2>September 2026</h2>
        <button><span class="text-lg">1</span></button>
        <button class="text-status-leave">
          <span class="text-lg">15</span>
          <span>Leave</span>
        </button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('LEAVE');
    });

    it('6. matches exact current date mapping (ignoring duplicate numbers)', () => {
      document.body.innerHTML = `
        <h3>Today — Tuesday, September 1</h3>
        <h2>September 2026</h2>
        <button><span class="text-lg">30</span></button>
        <button><span class="text-lg">31</span></button>
        <button class="bg-status-holiday/15"><span class="text-lg">1</span></button>
        <button><span class="text-lg">2</span></button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('HOLIDAY');
    });

    it('7. maps previous month dates (returns UNKNOWN due to month mismatch)', () => {
      document.body.innerHTML = `
        <h3>Today — Monday, August 31</h3>
        <h2>September 2026</h2>
        <button class="bg-status-holiday/15"><span class="text-lg">31</span></button>
        <button><span class="text-lg">1</span></button>
        <button><span class="text-lg">2</span></button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('UNKNOWN');
    });

    it('8. maps next month dates (returns UNKNOWN due to month mismatch)', () => {
      document.body.innerHTML = `
        <h3>Today — Thursday, October 1</h3>
        <h2>September 2026</h2>
        <button><span class="text-lg">1</span></button>
        <button><span class="text-lg">30</span></button>
        <button class="bg-status-holiday/15"><span class="text-lg">1</span></button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('UNKNOWN');
    });

    it('9. returns UNKNOWN on month mismatch format', () => {
      document.body.innerHTML = `
        <h3>Today — Thursday, September 10</h3>
        <h2>InvalidHeader</h2>
        <button><span class="text-lg">1</span></button>
        <button><span class="text-lg">10</span></button>
      `;

      expect(CalendarDetector.detectDayStatus()).toBe('UNKNOWN');
    });
  });

  describe('AttendanceDetector', () => {
    it('10. detects Punch In available', () => {
      document.body.innerHTML = `<button>Punch In</button>`;
      expect(AttendanceDetector.detectState()).toBe('PUNCH_IN_AVAILABLE');
    });

    it('11. detects Punch Out available', () => {
      document.body.innerHTML = `<button>Punch Out</button>`;
      expect(AttendanceDetector.detectState()).toBe('PUNCH_OUT_AVAILABLE');
    });

    it('12. detects disabled punch button as UNKNOWN', () => {
      document.body.innerHTML = `<button disabled>Punch In</button>`;
      expect(AttendanceDetector.detectState()).toBe('UNKNOWN');

      document.body.innerHTML = `<button class="pointer-events-none">Punch In</button>`;
      expect(AttendanceDetector.detectState()).toBe('UNKNOWN');
    });

    it('13. detects missing button as UNKNOWN', () => {
      document.body.innerHTML = `<div>No button here</div>`;
      expect(AttendanceDetector.detectState()).toBe('UNKNOWN');
    });
  });
  

});
