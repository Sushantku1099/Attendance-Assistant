import { DayStatus } from '../shared/types';

export class CalendarDetector {
  static getTodayFromDashboard(): string | null {
    const todayHeader = this.findTodayHeader();
    if (!todayHeader) {
      console.log(`[Attendance Assistant] "Today — " heading not found.`);
      return null;
    }

    const calendarHeader = this.findCalendarHeader();
    if (!calendarHeader) {
      console.log(`[Attendance Assistant] Calendar header not found.`);
      return null;
    }

    const todayText = todayHeader.textContent?.trim() || '';
    const calText = calendarHeader.textContent?.trim() || '';

    const todayMatch = todayText.match(/Today\s*[—-]\s*([a-zA-Z]+),\s*([a-zA-Z]+)\s*(\d+)/i);
    if (!todayMatch) {
      console.log('[Attendance Assistant] Malformed Today heading.');
      return null;
    }

    const [ , weekday, todayMonth, dayStr ] = todayMatch;
    
    const calParts = calText.split(' ');
    if (calParts.length < 2) return null;
    const calMonth = calParts[0];
    const yearStr = calParts[1];

    if (todayMonth.toLowerCase() !== calMonth.toLowerCase()) {
      console.log(`[Attendance Assistant] Month mismatch. Today: ${todayMonth}, Calendar: ${calMonth}`);
      return null;
    }

    const year = parseInt(yearStr, 10);
    const day = parseInt(dayStr, 10);
    const monthIndex = new Date(Date.parse(todayMonth + " 1, 2012")).getMonth();
    
    if (isNaN(monthIndex) || isNaN(year) || isNaN(day)) return null;

    // Validate if it is a real date (e.g. not Feb 30)
    const testDate = new Date(year, monthIndex, day);
    if (testDate.getFullYear() !== year || testDate.getMonth() !== monthIndex || testDate.getDate() !== day) {
      console.log(`[Attendance Assistant] Invalid calendar date: ${year}-${monthIndex + 1}-${day}`);
      return null;
    }

    return this.formatYMD(year, monthIndex, day);
  }

  static detectDayStatus(): DayStatus {
    return this.detectDay().status;
  }

  static detectDay(): { date: string | null; status: DayStatus } {
    const todayStr = this.getTodayFromDashboard();
    console.log(JSON.stringify({event:'DATE_DERIVED',date:todayStr}));
    if (!todayStr) {
      console.log(JSON.stringify({event:'FINAL_DAY_STATUS',date:null,status:'UNKNOWN',source:'invalid_website_date'}));
      return {date:null,status:'UNKNOWN'};
    }
    const headerStatus = this.todayHeaderHoliday() ? 'HOLIDAY' : 'UNKNOWN';
    console.log(JSON.stringify({event:'TODAY_HEADER_STATUS',date:todayStr,status:headerStatus,source:'today_header_badge'}));
    
    const calendarHeader = this.findCalendarHeader();
    if (!calendarHeader) return {date:todayStr,status:'UNKNOWN'};

    const text = calendarHeader.textContent?.trim() || '';
    const parts = text.split(' ');
    const monthName = parts[0];
    const year = parseInt(parts[1], 10);
    const monthIndex = new Date(Date.parse(monthName +" 1, 2012")).getMonth();

    const cellMap = this.mapCalendarCells(year, monthIndex);
    const todayCell = cellMap.get(todayStr);

    const cellStatus = todayCell ? this.evaluateCellStatus(todayCell) : 'UNKNOWN';
    console.log(JSON.stringify({event:'CALENDAR_CELL_STATUS',date:todayStr,status:cellStatus,source:'calendar_cell'}));
    const status = headerStatus === 'HOLIDAY' ? 'HOLIDAY' : cellStatus;
    const source = headerStatus === 'HOLIDAY' ? 'today_header_badge' : 'calendar_cell';
    console.log(JSON.stringify({event:'FINAL_DAY_STATUS',date:todayStr,status,source}));
    return {date:todayStr,status};
  }

  private static todayHeaderHoliday(): boolean {
    const header = this.findTodayHeader();
    const container = header?.parentElement;
    // Only the Today row: never scan the whole dashboard or calendar legend.
    if (!container || container === document.body || container === document.documentElement) return false;
    const visible = (element: Element): boolean => {
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true' ||
          style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
      }
      return true;
    };
    if (!visible(header!)) return false;
    return Array.from(container.children).filter(child => child !== header && !child.querySelector('h2, h3, button'))
      .some(branch => [branch, ...Array.from(branch.querySelectorAll('*'))].some(element => {
        if (!visible(element)) return false;
        const holidayClass = Array.from(element.classList).some(name => /^(bg|text|border)-status-holiday(?:\/[^\s]+)?$/.test(name));
        const holidayText = Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && /^holiday$/i.test(node.textContent?.trim() || ''));
        return holidayClass || holidayText;
      }));
  }

  static evaluateCellStatus(cell: HTMLElement): DayStatus {
    const textContent = cell.textContent?.toLowerCase() || '';
    if (textContent.includes('holiday')) return 'HOLIDAY';
    if (textContent.includes('leave')) return 'LEAVE';

    const html = cell.outerHTML.toLowerCase();
    const hasHolidayClass = html.includes('bg-status-holiday/15') || 
                            html.includes('border-status-holiday/30') || 
                            html.includes('text-status-holiday');
                            
    const hasLeaveClass = html.includes('bg-status-leave') || 
                          html.includes('text-status-leave');

    if (hasHolidayClass) return 'HOLIDAY';
    if (hasLeaveClass) return 'LEAVE';

    return 'WORKING_DAY';
  }

  private static mapCalendarCells(year: number, monthIndex: number): Map<string, HTMLElement> {
    const map = new Map<string, HTMLElement>();
    const buttons = Array.from(document.querySelectorAll('button'));
    
    const dateCells = buttons.filter(btn => {
      const spans = Array.from(btn.querySelectorAll('span'));
      return spans.some(s => /^\d+$/.test(s.textContent?.trim() || ''));
    });

    if (dateCells.length === 0) return map;

    const numbers = dateCells.map(btn => {
      const spans = Array.from(btn.querySelectorAll('span'));
      const numSpan = spans.find(s => /^\d+$/.test(s.textContent?.trim() || ''));
      return parseInt(numSpan?.textContent?.trim() || '0', 10);
    });

    let startIndex = -1;
    for (let i = 0; i < numbers.length; i++) {
      if (numbers[i] === 1) {
        if (i + 1 < numbers.length) {
           if (numbers[i+1] > 1) {
             startIndex = i;
             break;
           }
        } else {
           startIndex = i;
           break;
        }
      }
    }

    if (startIndex === -1) {
      return map; 
    }

    let prevMonth = monthIndex - 1;
    let prevYear = year;
    if (prevMonth < 0) { prevMonth = 11; prevYear--; }

    for (let i = 0; i < startIndex; i++) {
      const dateStr = this.formatYMD(prevYear, prevMonth, numbers[i]);
      map.set(dateStr, dateCells[i]);
    }

    let i = startIndex;
    while (i < numbers.length && (i === startIndex || numbers[i] > numbers[i-1])) {
      const dateStr = this.formatYMD(year, monthIndex, numbers[i]);
      map.set(dateStr, dateCells[i]);
      i++;
    }

    let nextMonth = monthIndex + 1;
    let nextYear = year;
    if (nextMonth > 11) { nextMonth = 0; nextYear++; }

    for (; i < numbers.length; i++) {
      const dateStr = this.formatYMD(nextYear, nextMonth, numbers[i]);
      map.set(dateStr, dateCells[i]);
    }

    return map;
  }

  private static formatYMD(year: number, month: number, day: number): string {
    const m = String(month + 1).padStart(2, '0');
    const d = String(day).padStart(2, '0');
    return `${year}-${m}-${d}`;
  }

  private static findCalendarHeader(): HTMLHeadingElement | null {
    const headings = Array.from(document.querySelectorAll('h2'));
    return headings.find(h => {
      const t = h.textContent?.trim() || '';
      return /^[a-zA-Z]+\s\d{4}$/.test(t);
    }) as HTMLHeadingElement || null;
  }

  private static findTodayHeader(): HTMLHeadingElement | null {
    const headings = Array.from(document.querySelectorAll('h3'));
    return headings.find(h => {
      const t = h.textContent?.trim() || '';
      return (t.startsWith('Today') && (t.includes('—') || t.includes('-')));
    }) as HTMLHeadingElement || null;
  }
}
