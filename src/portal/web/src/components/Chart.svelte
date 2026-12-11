<script lang="ts">
  import { onMount } from 'svelte';
  import { echarts, type EChartsCoreOption } from '../lib/echarts';

  // One ECharts chart. It fills its box, and follows the size of the box.
  let { option, height = '100%', label }: { option: EChartsCoreOption; height?: string; label: string } = $props();

  let box: HTMLDivElement;
  let chart: ReturnType<typeof echarts.init> | undefined;

  onMount(() =>
  {
    chart = echarts.init(box, undefined, { renderer: 'canvas' });
    chart.setOption(option);
    const observer = new ResizeObserver(() => chart?.resize());
    observer.observe(box);
    return () =>
    {
      observer.disconnect();
      chart?.dispose();
    };
  });

  $effect(() =>
  {
    chart?.setOption(option, true);
  });
</script>

<div class="chart" role="img" aria-label={label} style:height bind:this={box}></div>

<style>
  .chart { width: 100%; min-height: 0; }
</style>
