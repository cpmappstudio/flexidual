import type {
  ColumnDef,
  ColumnFiltersState,
  SortingState,
  OnChangeFn,
} from "@tanstack/react-table";

export interface FilterOption {
  value: string;
  label: string;
}

export interface FilterConfig {
  id: string;
  label: string;
  options: FilterOption[];
}

export interface DataTableProps<TData> {
  data: TData[];
  columns: ColumnDef<TData, unknown>[];
  filterColumn?: string;
  filterPlaceholder?: string;
  emptyMessage?: string;
  columnsMenuLabel?: string;
  /** Opt-in browser preference key, scoped by the caller to the user and table. */
  columnVisibilityKey?: string;
  exportButtonLabel?: string;
  filterConfigs?: FilterConfig[];
  filterAllLabel?: string;
  filtersMenuLabel?: string;
  previousLabel?: string;
  nextLabel?: string;
  selectedRowsLabel?: (selected: number, total: number) => string;
  resultsCountLabel?: (
    filtered: number,
    total: number,
    isFiltered: boolean,
  ) => string;
  initialSorting?: SortingState;
  initialColumnFilters?: ColumnFiltersState;
  pageSize?: number;
  paginate?: boolean;
  bordered?: boolean;
  scrollLabel?: string;
  caption?: string;
  rowGroup?: {
    key: (row: TData) => string;
    header: (row: TData) => React.ReactNode;
  };
  customFilter?: React.ReactNode;
  createAction?: React.ReactNode;
  onExport?: (rows: TData[]) => void;
  onFilteredRowCountChange?: (count: number) => void;
  onRowClick?: (row: TData) => void;
  server?: {
    sorting: SortingState;
    columnFilters: ColumnFiltersState;
    onSortingChange: OnChangeFn<SortingState>;
    onColumnFiltersChange: OnChangeFn<ColumnFiltersState>;
    pageIndex: number;
    hasNext: boolean;
    isLoading: boolean;
    onPrevious: () => void;
    onNext: () => void;
  };
}

export type Translator = (key: string) => string;
