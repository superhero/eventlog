<script lang="ts">
  // A column title that sorts the list. One column sorts at a time. The sorted column shows an
  // arrow, and the other columns a neutral icon (RFC 0054).
  let { label, column, sort, descending, onsort, align = 'start' }: {
    label: string;
    column: string;
    sort: string;
    descending: boolean;
    onsort: (column: string, descending: boolean) => void;
    align?: 'start' | 'end';
  } = $props();

  const on = $derived(sort === column);
</script>

<button type="button" class="sort" class:on style:justify-self={align} aria-label={on ? `Sort by ${label.toLowerCase()}, ${descending ? 'descending' : 'ascending'}` : `Sort by ${label.toLowerCase()}`} onclick={() => onsort(column, on ? !descending : descending)}>{label}<span class="icon" aria-hidden="true">{on ? (descending ? 'arrow_downward' : 'arrow_upward') : 'unfold_more'}</span></button>
