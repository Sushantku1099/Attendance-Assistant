import {CalendarDetector} from '../src/content/calendar-detector';
import {PageObserver} from '../src/content/page-observer';

const badge='<div class="inline-flex items-center rounded-full border px-2.5 py-0.5 transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 gap-1.5 text-xs font-medium bg-status-holiday/10 text-status-holiday border-status-holiday/20"><span class="h-1.5 w-1.5 rounded-full bg-status-holiday"></span>Holiday</div>';
function fixture(headerBadge=badge, cell='', day=27){
  document.body.innerHTML=`<div class="flex flex-wrap items-center gap-2"><h3 class="font-semibold text-foreground">Today — ${day===27?'Sunday':'Monday'}, September ${day}</h3>${headerBadge}</div><h2>September 2026</h2><button><span>1</span></button><button><span>${day}</span>${cell}</button>`;
}
beforeEach(()=>{jest.spyOn(console,'log').mockImplementation(()=>{});});
afterEach(()=>{jest.restoreAllMocks();document.body.innerHTML='';});
it('exact Today DOM overrides a current cell without Holiday text and supplies canonical state',()=>{
  fixture();
  expect(CalendarDetector.detectDay()).toEqual({date:'2026-09-27',status:'HOLIDAY'});
  expect(new PageObserver().getCurrentState()).toEqual(expect.objectContaining({todayDate:'2026-09-27',calendarStatus:'HOLIDAY'}));
  for(const event of ['DATE_DERIVED','TODAY_HEADER_STATUS','CALENDAR_CELL_STATUS','FINAL_DAY_STATUS']){
    expect((console.log as jest.Mock).mock.calls.some(([value])=>JSON.parse(value).event===event)).toBe(true);
  }
  expect(console.log).toHaveBeenCalledWith(JSON.stringify({event:'FINAL_DAY_STATUS',date:'2026-09-27',status:'HOLIDAY',source:'today_header_badge'}));
});
it.each(['bg-status-holiday/10','text-status-holiday','border-status-holiday/20'])('recognizes visible %s without literal text',className=>{
  fixture(`<div class="${className}"><span></span></div>`);
  expect(CalendarDetector.detectDayStatus()).toBe('HOLIDAY');
});
it('recognizes visible Holiday text without generated classes',()=>{
  fixture('<div><span>Holiday</span></div>');expect(CalendarDetector.detectDayStatus()).toBe('HOLIDAY');
});
it.each([27,28])('day %i without badge remains working, regardless of weekday',day=>{
  fixture('','',day);expect(CalendarDetector.detectDay()).toEqual({date:`2026-09-${day}`,status:'WORKING_DAY'});
});
it.each(['hidden','aria-hidden="true"','style="display:none"','style="visibility:hidden"','style="opacity:0"'])('ignores hidden badge: %s',attribute=>{
  fixture(`<div ${attribute}>${badge}</div>`);expect(CalendarDetector.detectDayStatus()).toBe('WORKING_DAY');
});
it('does not borrow holiday evidence from a legend or another date',()=>{
  fixture('');document.body.insertAdjacentHTML('beforeend',`<div>${badge}</div><button><span>28</span>Holiday</button>`);
  expect(CalendarDetector.detectDayStatus()).toBe('WORKING_DAY');
});
it('keeps Leave cell fallback and Holiday precedence',()=>{
  fixture('','Leave');expect(CalendarDetector.detectDayStatus()).toBe('LEAVE');
  fixture(badge,'Leave');expect(CalendarDetector.detectDayStatus()).toBe('HOLIDAY');
  fixture('','Holiday Leave');expect(CalendarDetector.detectDayStatus()).toBe('HOLIDAY');
});
it('still requires a matching website month before trusting badge',()=>{
  fixture();document.querySelector('h2')!.textContent='October 2026';
  expect(CalendarDetector.detectDay()).toEqual({date:null,status:'UNKNOWN'});
});
it('keeps exact date mapping with adjacent-month duplicate numbers',()=>{
  fixture('');document.querySelectorAll('button').forEach(button=>button.remove());
  document.body.insertAdjacentHTML('beforeend','<button><span>27</span>Holiday</button><button><span>1</span></button><button><span>27</span></button>');
  expect(CalendarDetector.detectDayStatus()).toBe('WORKING_DAY');
});
