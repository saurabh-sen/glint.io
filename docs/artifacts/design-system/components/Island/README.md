# Island

The notch itself: closed it's the hardware notch with a glow; open it's a 720 pt pane of tinted glass listing tasks by urgency.

**Closed**
- Idle: the notch's size and radius, with the brand glow.
- Working: ears beside the notch, a spinner on the left and elapsed time on the right, plus a label underneath.
- Finished: a 3 s peek showing the headline.

**Open**
- Sections in this order: Needs you, Running, Done. Height follows the content between 220 and 360 pt, then the list scrolls.
- Opens after 120 ms of hover. Clicking inside pins it open; Esc or a click elsewhere closes it.
- Size changes use `glint-spring`. The camera area at the top centre stays black.
