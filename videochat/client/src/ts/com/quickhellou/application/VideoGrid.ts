/**
 * Layout of the remote video tiles, for 1 to 30 people.
 *
 * Two modes:
 * - grid: equal tiles, as large as the space allows, a page at a time
 *   (12 on wide screens, 6 on tablets, 4 on phones);
 * - spotlight: one large tile (pinned person, screen share or current
 *   speaker) above a strip of small ones, also paged.
 *
 * Tiles off the current page get display: none. Through the SFU that matters
 * for bandwidth: LiveKit sends no video for hidden tiles and sends each
 * visible tile the quality that fits its size (adaptive stream).
 *
 * plan() is pure (no DOM), so it can be reasoned about and tested alone.
 */
export type LayoutMode = 'grid' | 'spotlight'

export interface LayoutInput {
  /** Tile ids in display order (speakers first, see RemoteVideos). */
  ids: string[]
  /** Size of the area for the tiles, in CSS pixels. */
  width: number
  height: number
  mode: LayoutMode
  /** Tile shown large in spotlight mode; the first id when not given. */
  stageId?: string
  /** Requested page, clamped to the pages there are. */
  page: number
}

export interface LayoutPlan {
  mode: LayoutMode
  /** Tiles shown, in order (the stage tile first in spotlight mode). */
  visible: string[]
  stageId: string | null
  cols: number
  rows: number
  page: number
  pages: number
}

export class VideoGrid {
  /** Shape the grid optimises for (camera video). */
  public static TILE_ASPECT: number = 16 / 9

  /** Tiles per grid page for a given area width. */
  public static pageSize(width: number): number {
    if (width >= 1000) {
      return 12
    }
    return width >= 600 ? 6 : 4
  }

  /** Small tiles below the stage in spotlight mode. */
  public static stripSize(width: number): number {
    if (width >= 1000) {
      return 5
    }
    return width >= 600 ? 4 : 3
  }

  /** Grids whose tiles are this close in size count as equally good. */
  public static SIZE_TOLERANCE: number = 0.1

  /**
   * Columns and rows that make n tiles of TILE_ASPECT as large as possible.
   * Between grids of about the same tile size, a wide area gets more columns
   * and a tall one more rows (two people side by side on a laptop, stacked
   * on a phone).
   */
  public static bestGrid(n: number, width: number, height: number): { cols: number; rows: number } {
    if (n <= 0) {
      return { cols: 1, rows: 1 }
    }
    const w: number = Math.max(width, 1)
    const h: number = Math.max(height, 1)
    const options: { cols: number; rows: number; size: number }[] = []
    for (let cols = 1; cols <= n; cols++) {
      const rows: number = Math.ceil(n / cols)
      if (cols > 1 && Math.ceil(n / (cols - 1)) === rows) {
        continue // same rows with fewer columns: only adds empty cells
      }
      // Width of a tile when it is limited by the cell's width or height.
      options.push({ cols, rows, size: Math.min(w / cols, (h / rows) * VideoGrid.TILE_ASPECT) })
    }
    const largest: number = Math.max.apply(null, options.map((o) => o.size))
    const good = options.filter((o) => o.size >= largest * (1 - VideoGrid.SIZE_TOLERANCE))
    const wide: boolean = w >= h
    good.sort((a, b) => (wide ? b.cols - a.cols : a.cols - b.cols))
    return { cols: good[0].cols, rows: good[0].rows }
  }

  public static plan(input: LayoutInput): LayoutPlan {
    const ids: string[] = input.ids
    if (ids.length === 0) {
      return { mode: input.mode, visible: [], stageId: null, cols: 1, rows: 1, page: 0, pages: 1 }
    }
    if (input.mode === 'spotlight' && ids.length > 1) {
      const stageId: string = ids.indexOf(input.stageId) >= 0 ? input.stageId : ids[0]
      const others: string[] = ids.filter((id: string) => id !== stageId)
      const size: number = VideoGrid.stripSize(input.width)
      const pages: number = Math.ceil(others.length / size)
      const page: number = VideoGrid.clamp(input.page, pages)
      const strip: string[] = others.slice(page * size, (page + 1) * size)
      return {
        mode: 'spotlight',
        visible: [stageId].concat(strip),
        stageId,
        cols: Math.max(strip.length, 1),
        rows: 2,
        page,
        pages,
      }
    }
    const size: number = VideoGrid.pageSize(input.width)
    const pages: number = Math.ceil(ids.length / size)
    const page: number = VideoGrid.clamp(input.page, pages)
    const visible: string[] = ids.slice(page * size, (page + 1) * size)
    const grid = VideoGrid.bestGrid(visible.length, input.width, input.height)
    return { mode: 'grid', visible, stageId: null, cols: grid.cols, rows: grid.rows, page, pages }
  }

  private static clamp(page: number, pages: number): number {
    return Math.min(Math.max(page || 0, 0), Math.max(pages - 1, 0))
  }
}
