// Apache ECharts draws each chart of the Overview (RFC 0054). Only the parts in use are
// registered, so the bundle stays small.
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, GraphicComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, GraphicComponent, CanvasRenderer]);

export { echarts };
export type { EChartsCoreOption } from 'echarts/core';

// The recessive axes and grid of the design.
export const axis = {
  axisLine: { lineStyle: { color: '#262626' } },
  axisTick: { show: false },
  axisLabel: { color: '#999', fontFamily: 'ui-monospace, monospace', fontSize: 11 },
  splitLine: { lineStyle: { color: '#262626' } },
};

export const tooltip = {
  backgroundColor: '#222',
  borderWidth: 0,
  textStyle: { color: '#eee', fontSize: 12 },
};
