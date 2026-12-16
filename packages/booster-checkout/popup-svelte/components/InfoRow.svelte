<!-- booster-plugins/packages/booster-checkout/popup-svelte/components/InfoRow.svelte -->
<script lang="ts">
  interface Props {
    label: string;            // "Логин:" / "Получите:"
    value: string;            // "username" / "100 ₽"
    // New Year event tickets granted for this top-up ("+ 10200 🎟" after the
    // value). null / 0 → no suffix. ticketIcon is the build-time ticket.svg
    // define (trusted markup), rendered via {@html}.
    tickets?: number | null;
    ticketIcon?: string;
  }
  let { label, value, tickets = null, ticketIcon = '' }: Props = $props();
  const showTickets = $derived(typeof tickets === 'number' && tickets > 0);
</script>

<div class="row">
  <span class="label">{label}</span>
  <span class="dots"></span>
  <span class="value">{value}{#if showTickets}<span class="plus">{' + '}</span><span class="tickets" data-tickets={tickets}>{tickets}<span class="ticket-icon" aria-hidden="true">{@html ticketIcon}</span></span>{/if}</span>
</div>

<style>
  /* Figma 245:324 + 245:330 + 245:327: label ("Логин:" / "Получите:")
   * and the dotted leader are at 50% opacity (secondary chrome), the
   * value on the right is at full opacity (primary content the user
   * scans for). Applying opacity per-element rather than on .row keeps
   * the value pure white instead of dimmed.
   *
   * Weight: all three Figma text nodes (label + value) specify
   * `fontWeight="500"` (Motiva Sans Medium), hence the unified Medium
   * weight on label AND value. Steam's runtime substitutes 500 → 400
   * (see tokens.css typography comment); the design intent is still
   * captured in the source. */
  .row {
    display: flex; align-items: center;
    height: 16px; gap: 4px;
  }
  .label {
    font: var(--booster-fw-medium) 12px/16px var(--booster-font-stack);
    color: var(--booster-text-primary);
    flex-shrink: 0;
    opacity: 0.5;
  }
  .value {
    font: var(--booster-fw-medium) 12px/16px var(--booster-font-stack);
    color: var(--booster-text-primary);
    flex-shrink: 0;
  }
  /* Event tickets suffix: number + ticket icon in the TotalBox green. */
  .value { display: inline-flex; align-items: center; }
  .plus { white-space: pre; }
  .tickets {
    display: inline-flex; align-items: center; gap: 4px;
    color: var(--booster-total-green);
  }
  .ticket-icon { display: inline-flex; }
  /* Digit height (cap), not the 12px font box; 0.72em is the fallback. */
  .ticket-icon :global(svg) { display: block; width: auto; height: 0.72em; height: 1cap; }
  .dots {
    flex: 1;
    height: 2px;
    /* True dotted leader (per Figma): radial-gradient circles, repeated. */
    background-image: radial-gradient(circle, currentColor 1px, transparent 1px);
    background-size: 4px 2px;
    background-repeat: repeat-x;
    color: var(--booster-text-primary);
    opacity: 0.5;
    margin: 0 4px;
    align-self: end;
    margin-bottom: 4px;
  }
</style>
