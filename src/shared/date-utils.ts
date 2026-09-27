export class DateUtils {
  static getTodayString(): string {
    const today = new Date();
    return this.formatDate(today);
  }

  static formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }



  static parseTime(timeStr: string): { hours: number; minutes: number } {
    const [hours, minutes] = timeStr.split(':').map(Number);
    return { hours, minutes };
  }

  static isCurrentMonthYear(monthStr: string, yearStr: string): boolean {
    const today = new Date();
    const currentMonth = today.toLocaleString('default', { month: 'long' });
    const currentYear = today.getFullYear().toString();
    
    return monthStr.toLowerCase() === currentMonth.toLowerCase() && yearStr === currentYear;
  }
}
