import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpDown,
  FileCheck2,
  ListFilter,
  Search,
  Layers3,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import PageHeader from "../components/PageHeader.jsx";
import FilterMultiSelect from "../components/FilterMultiSelect.jsx";
import {
  Modal,
  Badge,
  Avatar,
  Empty,
  ErrorBox,
  Loading,
  prettyDate,
} from "../components/UI.jsx";
import { api } from "../lib/api.js";
import { RequestDetail, ApprovalDateField } from "./ApprovalsPage.jsx";
import "./tasks-page.css";
import "./approval-bases-page.css";

const approvalStatuses = [
  "DRAFT",
  "SUBMITTED",
  "PENDING",
  "CHANGES_REQUESTED",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
];

const NO_DEPARTMENT = "__no_department__";
const NO_APPROVER = "__no_approver__";
const PAGE_SIZE = 50;

const DEFAULT_BASE_FILTERS = {
  statuses: [],
  requesterIds: [],
  departmentIds: [],
  approverIds: [],
  createdFrom: "",
  createdTo: "",
  submittedFrom: "",
  submittedTo: "",
};

const BASE_SORT_OPTIONS = [
  ["created_desc", "Created · newest"],
  ["created_asc", "Created · oldest"],
  ["submitted_desc", "Submitted · newest"],
  ["submitted_asc", "Submitted · oldest"],
  ["title_asc", "Title · A to Z"],
  ["title_desc", "Title · Z to A"],
  ["requester_asc", "Requester · A to Z"],
  ["requester_desc", "Requester · Z to A"],
  ["department_asc", "Department · A to Z"],
  ["department_desc", "Department · Z to A"],
  ["approver_asc", "Approver · A to Z"],
  ["approver_desc", "Approver · Z to A"],
  ["status", "Status"],
];

function formatBaseValue(value, column, peopleById = new Map(), record) {
  if (column?.type === "file") {
    const names = new Map((record?.attachments || []).map((link) => [link.fileId, link.file?.originalName]));
    return (Array.isArray(value) ? value.map((id) => names.get(id) || "Unavailable file").join(", ") : "") || "—";
  }
  if (value === undefined || value === null || value === "") return "—";
  if (column?.type === "checkbox") return value ? "Yes" : "No";
  if (column?.type === "assigned_persons") {
    const ids = Array.isArray(value) ? value : [value];
    return ids.map((id) => peopleById.get(id)?.displayName || "Unavailable employee").join(", ") || "—";
  }
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function searchableBaseValue(value, column, peopleById, record) {
  if (column?.type === "file") return formatBaseValue(value, column, peopleById, record);
  if (value === undefined || value === null) return "";
  if (column?.type === "assigned_persons") return formatBaseValue(value, column, peopleById);
  if (Array.isArray(value)) return value.join(" ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function ApprovalStepProgress({ record }) {
  const steps = record.steps || [];
  const total = steps.length || record.workflowSnapshot?.definitions?.length || 0;
  if (!total) return null;
  const resolved = steps.filter((step) =>
    ["APPROVED", "SKIPPED"].includes(step.status),
  ).length;
  const count = record.status === "APPROVED" ? total : resolved;
  const progressLabel = `${count}/${total} review paths resolved`;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1" aria-label={progressLabel} title={progressLabel}>
      {Array.from({ length: total }, (_, index) => (
        <span key={index} className={`h-2.5 w-2.5 rounded-full ${index < count ? "bg-emerald-500" : "bg-slate-200"}`} />
      ))}
      <span className="ml-1 text-[10px] font-medium text-slate-400">{count}/{total}</span>
    </div>
  );
}

export default function ApprovalBasesPage() {
  const navigate = useNavigate();
  const { typeId } = useParams();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(DEFAULT_BASE_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortBy, setSortBy] = useState("created_desc");
  const [page, setPage] = useState(1);
  const [selectedRequestId, setSelectedRequestId] = useState(null);

  const bases = useQuery({
    queryKey: ["approval-bases"],
    queryFn: () => api("/approval-bases").then((response) => response.data),
  });

  useEffect(() => {
    if (!typeId && bases.data?.length)
      navigate(`/approvals/bases/${bases.data[0].id}`, { replace: true });
  }, [bases.data, navigate, typeId]);

  useEffect(() => {
    setSearch("");
    setFilters(DEFAULT_BASE_FILTERS);
    setFiltersOpen(false);
    setSortBy("created_desc");
    setPage(1);
    setSelectedRequestId(null);
  }, [typeId]);

  useEffect(() => {
    setPage(1);
  }, [search, filters, sortBy]);

  const records = useQuery({
    queryKey: ["approval-base-records", typeId],
    enabled: Boolean(typeId),
    queryFn: async () => {
      const fetchPage = (pageNumber) =>
        api(
          `/approval-bases/${typeId}/records?${new URLSearchParams({
            page: String(pageNumber),
            pageSize: "100",
          }).toString()}`,
        ).then((response) => response.data);

      const first = await fetchPage(1);
      const pages = [first];
      for (
        let pageNumber = 2;
        pageNumber <= first.pagination.pageCount;
        pageNumber += 1
      ) {
        pages.push(await fetchPage(pageNumber));
      }

      const columnMap = new Map();
      for (const result of pages)
        for (const column of result.columns || [])
          if (!columnMap.has(column.key)) columnMap.set(column.key, column);

      return {
        ...first,
        columns: [...columnMap.values()],
        records: pages.flatMap((result) => result.records || []),
      };
    },
  });

  const selectedRequest = useQuery({
    queryKey: ["approval", selectedRequestId],
    enabled: Boolean(selectedRequestId),
    queryFn: () =>
      api(`/approval-requests/${selectedRequestId}`).then(
        (response) => response.data,
      ),
  });

  const selectedBase = (bases.data || []).find((item) => item.id === typeId);
  const hasPeopleColumns = (records.data?.columns || []).some((column) => column.type === "assigned_persons");
  const people = useQuery({
    queryKey: ["approval-all-people"],
    queryFn: () => api("/users").then((response) => response.data),
    enabled: hasPeopleColumns,
  });
  const peopleById = useMemo(() => new Map((people.data || []).map((person) => [person.id, person])), [people.data]);
  const columnsByKey = useMemo(() => new Map((records.data?.columns || []).map((column) => [column.key, column])), [records.data?.columns]);
  const allRecords = records.data?.records || [];

  const filterOptions = useMemo(() => {
    const requesters = new Map();
    const departments = new Map();
    const approvers = new Map();

    for (const record of allRecords) {
      if (record.requester?.id)
        requesters.set(record.requester.id, record.requester);
      if (record.department?.id)
        departments.set(record.department.id, record.department);
      const approver = record.steps?.find((step) => step.status === "PENDING")?.approver;
      if (approver?.id) approvers.set(approver.id, approver);
    }

    return {
      requesters: [...requesters.values()].sort((left, right) =>
        left.displayName.localeCompare(right.displayName),
      ),
      departments: [...departments.values()].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
      approvers: [...approvers.values()].sort((left, right) =>
        left.displayName.localeCompare(right.displayName),
      ),
    };
  }, [allRecords]);

  const filteredRecords = useMemo(() => {
    const normalized = search.trim().toLowerCase();

    return allRecords.filter((record) => {
      const approver = record.steps?.find((step) => step.status === "PENDING")?.approver;
      const searchMatch =
        !normalized ||
        [
          record.title,
          record.requester?.displayName,
          record.requester?.email,
          record.department?.name,
          approver?.displayName,
          ...Object.entries(record.data || {}).map(([key, value]) =>
            searchableBaseValue(value, record.workflowSnapshot?.formSchema?.[key] || columnsByKey.get(key), peopleById, record)),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(normalized);

      const statusMatch =
        !filters.statuses.length || filters.statuses.includes(record.status);
      const requesterMatch =
        !filters.requesterIds.length ||
        filters.requesterIds.includes(record.requester?.id);
      const departmentId = record.department?.id || NO_DEPARTMENT;
      const departmentMatch =
        !filters.departmentIds.length ||
        filters.departmentIds.includes(departmentId);
      const approverId = approver?.id || NO_APPROVER;
      const approverMatch =
        !filters.approverIds.length || filters.approverIds.includes(approverId);

      const createdAt = record.createdAt ? new Date(record.createdAt) : null;
      const submittedAt = record.submittedAt
        ? new Date(record.submittedAt)
        : null;
      const createdFromMatch =
        !filters.createdFrom ||
        (createdAt && createdAt >= new Date(`${filters.createdFrom}T00:00:00`));
      const createdToMatch =
        !filters.createdTo ||
        (createdAt &&
          createdAt <= new Date(`${filters.createdTo}T23:59:59.999`));
      const submittedFromMatch =
        !filters.submittedFrom ||
        (submittedAt &&
          submittedAt >= new Date(`${filters.submittedFrom}T00:00:00`));
      const submittedToMatch =
        !filters.submittedTo ||
        (submittedAt &&
          submittedAt <= new Date(`${filters.submittedTo}T23:59:59.999`));

      return (
        searchMatch &&
        statusMatch &&
        requesterMatch &&
        departmentMatch &&
        approverMatch &&
        createdFromMatch &&
        createdToMatch &&
        submittedFromMatch &&
        submittedToMatch
      );
    });
  }, [allRecords, search, filters, columnsByKey, peopleById]);

  const sortedRecords = useMemo(() => {
    const requesterName = (record) => record.requester?.displayName || "";
    const departmentName = (record) => record.department?.name || "";
    const approverName = (record) =>
      record.steps?.find((step) => step.status === "PENDING")?.approver?.displayName || "";

    return filteredRecords.slice().sort((left, right) => {
      let result = 0;

      if (sortBy === "created_desc")
        result = new Date(right.createdAt) - new Date(left.createdAt);
      else if (sortBy === "created_asc")
        result = new Date(left.createdAt) - new Date(right.createdAt);
      else if (sortBy === "submitted_desc")
        result =
          (right.submittedAt ? new Date(right.submittedAt).getTime() : 0) -
          (left.submittedAt ? new Date(left.submittedAt).getTime() : 0);
      else if (sortBy === "submitted_asc") {
        const leftValue = left.submittedAt
          ? new Date(left.submittedAt).getTime()
          : Number.MAX_SAFE_INTEGER;
        const rightValue = right.submittedAt
          ? new Date(right.submittedAt).getTime()
          : Number.MAX_SAFE_INTEGER;
        result = leftValue - rightValue;
      } else if (sortBy === "title_asc")
        result = left.title.localeCompare(right.title);
      else if (sortBy === "title_desc")
        result = right.title.localeCompare(left.title);
      else if (sortBy === "requester_asc")
        result = requesterName(left).localeCompare(requesterName(right));
      else if (sortBy === "requester_desc")
        result = requesterName(right).localeCompare(requesterName(left));
      else if (sortBy === "department_asc")
        result = departmentName(left).localeCompare(departmentName(right));
      else if (sortBy === "department_desc")
        result = departmentName(right).localeCompare(departmentName(left));
      else if (sortBy === "approver_asc")
        result = approverName(left).localeCompare(approverName(right));
      else if (sortBy === "approver_desc")
        result = approverName(right).localeCompare(approverName(left));
      else if (sortBy === "status")
        result =
          approvalStatuses.indexOf(left.status) -
          approvalStatuses.indexOf(right.status);

      return (
        result ||
        new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
      );
    });
  }, [filteredRecords, sortBy]);

  const pageCount = Math.max(1, Math.ceil(sortedRecords.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRecords = sortedRecords.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  const payload = records.data
    ? {
        ...records.data,
        records: pageRecords,
        pagination: {
          page: safePage,
          pageSize: PAGE_SIZE,
          total: sortedRecords.length,
          pageCount,
        },
      }
    : undefined;

  const advancedFilterCount = [
    filters.statuses.length,
    filters.requesterIds.length,
    filters.departmentIds.length,
    filters.approverIds.length,
    Boolean(filters.createdFrom),
    Boolean(filters.createdTo),
    Boolean(filters.submittedFrom),
    Boolean(filters.submittedTo),
  ].filter(Boolean).length;

  const toggleFilterValue = (key, value) =>
    setFilters((current) => ({
      ...current,
      [key]: current[key].includes(value)
        ? current[key].filter((item) => item !== value)
        : [...current[key], value],
    }));

  const setFilterValue = (key, value) =>
    setFilters((current) => ({ ...current, [key]: value }));

  const clearFilters = () => setFilters(DEFAULT_BASE_FILTERS);

  return (
    <>
      <div className="tasks-page approval-bases-page">
        <PageHeader
          title={
            <span className="approval-bases-page-title">
              <span className="approval-bases-page-title-icon" aria-hidden="true">
                <Layers3 size={21} />
              </span>
              <span>Approval Bases</span>
            </span>
          }
          description="Workspace Config & Form Workflows"
          action={
            <button
              type="button"
              className="btn-secondary approval-bases-back"
              onClick={() => navigate("/approvals")}
            >
              <ArrowLeft size={16} />
              Back to approvals
            </button>
          }
        />

        <div className="approval-bases-layout">
          <aside className="approval-bases-nav" aria-label="Request types">
            <div className="approval-bases-nav-heading">
              <span>Request types</span>
              <span className="approval-bases-active-count">
                {(bases.data || []).filter((base) => base.status === "ACTIVE").length} active
              </span>
            </div>
            <div className="approval-bases-nav-list">
              {bases.isLoading ? (
                <Loading />
              ) : bases.error ? (
                <ErrorBox error={bases.error} />
              ) : (bases.data || []).length ? (
                (bases.data || []).map((base) => (
                  <button
                    type="button"
                    key={base.id}
                    className={`approval-bases-nav-item ${typeId === base.id ? "approval-bases-nav-item--active" : ""}`}
                    aria-current={typeId === base.id ? "page" : undefined}
                    onClick={() => navigate(`/approvals/bases/${base.id}`)}
                  >
                    <span className="approval-bases-nav-item-icon" aria-hidden="true">
                      <FileCheck2 size={16} />
                    </span>
                    <span className="approval-bases-nav-item-info">
                      <span className="approval-bases-nav-item-name" title={base.name}>{base.name}</span>
                      <span className="approval-bases-nav-item-code">{base.code}</span>
                    </span>
                    <span className="approval-bases-nav-item-side">
                      <span className="approval-bases-record-count">{base.recordCount}</span>
                      <span className={`approval-bases-nav-item-state ${base.status === "ACTIVE" ? "is-active" : ""}`}>
                        <span className="approval-bases-nav-state-dot" aria-hidden="true" />
                        {base.status.toLowerCase()}
                      </span>
                    </span>
                  </button>
                ))
              ) : (
                <Empty
                  title="No approval bases"
                  text="Create a request type to create its data base."
                />
              )}
            </div>
          </aside>

        <main className="approval-bases-content">
          {!typeId ? (
            <div className="card">
              {bases.isLoading ? (
                <Loading />
              ) : (
                <Empty
                  title="No base selected"
                  text="Choose a request type to browse its records."
                />
              )}
            </div>
          ) : (
            <>
              <div className="approval-bases-records-surface">
              <section className="approval-bases-records-panel">
                <div className="approval-bases-records-header">
                  <div className="approval-bases-records-summary">
                    <div className="approval-bases-records-heading">
                      <h2 title={records.data?.type?.name || selectedBase?.name || "Approval base"}>
                        {records.data?.type?.name || selectedBase?.name || "Approval base"}
                      </h2>
                      {(records.data?.type?.status || selectedBase?.status) && (
                        <Badge value={records.data?.type?.status || selectedBase?.status} />
                      )}
                    </div>
                    <p className="approval-bases-records-meta">
                      {records.data?.type?.code || selectedBase?.code}
                      {records.data
                        ? ` · ${allRecords.length} record${allRecords.length === 1 ? "" : "s"}`
                        : ""}
                    </p>
                    {(records.data?.type?.description || selectedBase?.description) && (
                      <p className="approval-bases-records-description">
                        {records.data?.type?.description || selectedBase?.description}
                      </p>
                    )}
                  </div>
                  <div className="approval-bases-records-toolbar">
                    <label className="task-search-bar approval-bases-record-search">
                      <Search size={16} aria-hidden="true" />
                      <input
                        className="input"
                        aria-label="Search approval base"
                        placeholder="Search records..."
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </label>
                  <div className="relative">
                    <button
                      type="button"
                      className={`btn-secondary task-filter-trigger approval-bases-filter-button ${
                        advancedFilterCount ? "task-filter-trigger--active" : ""
                      }`}
                      onClick={() => setFiltersOpen((current) => !current)}
                      aria-expanded={filtersOpen}
                    >
                      <ListFilter size={16} />
                      <span>Filter</span>
                      {advancedFilterCount > 0 && (
                        <span className="task-filter-count-badge">
                          {advancedFilterCount}
                        </span>
                      )}
                    </button>

                    {filtersOpen && (
                      <Modal
                        className="task-filter-panel approval-filter-panel approval-bases-filter-panel"
                        title="Filter approval base"
                        subtitle="Refine records in this request type."
                        onClose={() => setFiltersOpen(false)}
                      >

                        <div className="task-filter-utilities">
                          <span className="task-filter-count">
                            {advancedFilterCount
                              ? `${advancedFilterCount} active filter${advancedFilterCount === 1 ? "" : "s"}`
                              : "Refine approval records"}
                          </span>
                          <button
                            type="button"
                            className="btn-secondary task-filter-clear"
                            onClick={clearFilters}
                            disabled={!advancedFilterCount}
                          >
                            Clear all
                          </button>
                        </div>

                        <div className="task-filter-fields grid gap-5 md:grid-cols-2">
                          <div className="md:col-span-2">
                            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                              Status
                            </p>
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                              {approvalStatuses.map((status) => (
                                <label
                                  key={status}
                                  className="task-filter-choice flex cursor-pointer items-center gap-2 rounded-lg border border-slate-100 px-2.5 py-2 text-xs text-slate-600"
                                >
                                  <input
                                    type="checkbox"
                                    checked={filters.statuses.includes(status)}
                                    onChange={() =>
                                      toggleFilterValue("statuses", status)
                                    }
                                  />
                                  <span>{status.replaceAll("_", " ")}</span>
                                </label>
                              ))}
                            </div>
                          </div>

                          <FilterMultiSelect
                            label="Requester"
                            values={filters.requesterIds}
                            options={filterOptions.requesters.map((requester) => ({
                              value: requester.id,
                              label: requester.displayName,
                              userId: requester.id,
                              photoUrl: requester.avatarUrl,
                            }))}
                            onToggle={(value) => toggleFilterValue("requesterIds", value)}
                          />

                          <FilterMultiSelect
                            label="Department"
                            kind="department"
                            values={filters.departmentIds}
                            options={[
                              { value: NO_DEPARTMENT, label: "No department" },
                              ...filterOptions.departments.map((department) => ({
                                value: department.id,
                                label: department.name,
                              })),
                            ]}
                            onToggle={(value) => toggleFilterValue("departmentIds", value)}
                          />

                          <div className="md:col-span-2">
                            <FilterMultiSelect
                              label="Current approver"
                              values={filters.approverIds}
                              options={[
                                { value: NO_APPROVER, label: "No current approver" },
                                ...filterOptions.approvers.map((approver) => ({
                                  value: approver.id,
                                  label: approver.displayName,
                                  userId: approver.id,
                                  photoUrl: approver.avatarUrl,
                                })),
                              ]}
                              onToggle={(value) => toggleFilterValue("approverIds", value)}
                            />
                          </div>

                          <div className="approval-bases-filter-dates grid grid-cols-1 gap-3 sm:grid-cols-2 md:col-span-2">
                            <ApprovalDateField
                              label="Created from"
                              value={filters.createdFrom}
                              onChange={(value) => setFilterValue("createdFrom", value)}
                            />
                            <ApprovalDateField
                              label="Created to"
                              value={filters.createdTo}
                              onChange={(value) => setFilterValue("createdTo", value)}
                            />
                            <ApprovalDateField
                              label="Submitted from"
                              value={filters.submittedFrom}
                              onChange={(value) => setFilterValue("submittedFrom", value)}
                            />
                            <ApprovalDateField
                              label="Submitted to"
                              value={filters.submittedTo}
                              onChange={(value) => setFilterValue("submittedTo", value)}
                            />
                          </div>
                        </div>

                        <div className="task-filter-footer sticky bottom-0 flex items-center justify-between border-t border-slate-100 bg-white">
                          <span className="hidden text-xs text-slate-400 sm:inline">
                            Select multiple values with checkboxes.
                          </span>
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => setFiltersOpen(false)}
                          >
                            Done
                          </button>
                        </div>
                      </Modal>
                    )}
                  </div>

                  <label className="task-sort-control approval-bases-sort-control">
                    <ArrowUpDown size={15} className="text-slate-400" />
                    <select
                      aria-label="Sort approval base"
                      className="input app-modern-select task-sort-select"
                      value={sortBy}
                      onChange={(event) => setSortBy(event.target.value)}
                    >
                      {BASE_SORT_OPTIONS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  </div>
                </div>

                {(advancedFilterCount > 0 || search.trim()) && (
                  <div className="approval-bases-active-filters flex flex-wrap items-center gap-2 text-xs">
                    {advancedFilterCount > 0 && (
                      <span className="approval-bases-active-filter-chip">
                        {advancedFilterCount} filter
                        {advancedFilterCount === 1 ? "" : "s"} active
                      </span>
                    )}
                    <span className="text-slate-400">
                      {sortedRecords.length} matching record
                      {sortedRecords.length === 1 ? "" : "s"}
                    </span>
                    <button
                      type="button"
                      className="font-semibold text-slate-500"
                      onClick={() => {
                        setSearch("");
                        clearFilters();
                      }}
                    >
                      Clear
                    </button>
                  </div>
                )}
              </section>

              <ErrorBox error={records.error} />

              {records.isLoading ? (
                <div className="card">
                  <Loading />
                </div>
              ) : payload?.records?.length ? (
                <>
                  <section className="approval-base-table-section">
                    <div className="approval-base-table-wrap">
                      <table className="approval-base-table min-w-max w-full border-separate border-spacing-0 text-left text-sm">
                        <thead className="sticky top-0 z-20 bg-slate-50 text-xs uppercase tracking-wide text-slate-400">
                          <tr>
                            <th className="approval-base-request-cell md:sticky left-0 z-30 min-w-[260px] max-w-[260px] border-b border-r border-slate-200 bg-slate-50 px-4 py-3 font-semibold">
                              Request
                            </th>
                            <th className="approval-base-requester-cell sticky left-[260px] z-30 min-w-[180px] border-b border-r border-slate-200 bg-slate-50 px-4 py-3 font-semibold">
                              Requester
                            </th>
                            <th className="min-w-[160px] border-b border-slate-200 px-4 py-3 font-semibold">
                              Department
                            </th>
                            {(payload.columns || []).map((column) => (
                              <th
                                key={column.key}
                                className="min-w-[160px] border-b border-slate-200 px-4 py-3 font-semibold"
                                title={
                                  column.legacy
                                    ? "Field from an earlier request type version"
                                    : undefined
                                }
                              >
                                {column.label}
                                {column.legacy ? " *" : ""}
                              </th>
                            ))}
                            <th className="min-w-[130px] border-b border-slate-200 px-4 py-3 font-semibold">
                              Status
                            </th>
                            <th className="min-w-[180px] border-b border-slate-200 px-4 py-3 font-semibold">
                              Current approver
                            </th>
                            <th className="min-w-[150px] border-b border-slate-200 px-4 py-3 font-semibold">
                              Submitted
                            </th>
                            <th className="min-w-[150px] border-b border-slate-200 px-4 py-3 font-semibold">
                              Created
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {payload.records.map((record) => (
                            <tr
                              key={record.id}
                              className="group approval-base-record-row cursor-pointer"
                              onClick={() => setSelectedRequestId(record.id)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  setSelectedRequestId(record.id);
                                }
                              }}
                              tabIndex={0}
                              aria-label={`View ${record.title}`}
                            >
                              <td className="approval-base-request-cell md:sticky left-0 z-10 min-w-[260px] max-w-[260px] border-b border-r border-slate-100 bg-white px-4 py-3 transition group-hover:bg-slate-50">
                                <p className="truncate font-semibold text-slate-700">
                                  {record.title}
                                </p>
                                <p className="mt-0.5 text-[11px] text-slate-400">
                                  v{record.approvalTypeVersion}
                                </p>
                              </td>
                              <td className="approval-base-requester-cell sticky left-[260px] z-10 min-w-[180px] border-b border-r border-slate-100 bg-white px-4 py-3 text-slate-600 transition group-hover:bg-slate-50">
                                <span className="flex min-w-0 items-center gap-2">
                                  <Avatar small name={record.requester.displayName} userId={record.requester.id} photoUrl={record.requester.avatarUrl} />
                                  <span className="min-w-0 truncate" title={record.requester.displayName}>{record.requester.displayName}</span>
                                </span>
                              </td>
                              <td className="border-b border-slate-100 px-4 py-3 text-slate-500 transition group-hover:bg-slate-50">
                                {record.department?.name || "—"}
                              </td>
                              {(payload.columns || []).map((column) => (
                                <td
                                  key={column.key}
                                  className="max-w-[320px] border-b border-slate-100 px-4 py-3 text-slate-600 transition group-hover:bg-slate-50"
                                >
                                  <span className="block truncate">
                                    {formatBaseValue(
                                      record.data?.[column.key],
                                      record.workflowSnapshot?.formSchema?.[column.key] || column,
                                      peopleById,
                                      record,
                                    )}
                                  </span>
                                </td>
                              ))}
                              <td className="border-b border-slate-100 px-4 py-3 transition group-hover:bg-slate-50">
                                <Badge value={record.status} />
                                <ApprovalStepProgress record={record} />
                              </td>
                              <td className="border-b border-slate-100 px-4 py-3 text-slate-500 transition group-hover:bg-slate-50">
                                {record.steps?.find((step) => step.status === "PENDING")?.approver?.displayName ||
                                  "—"}
                              </td>
                              <td className="border-b border-slate-100 px-4 py-3 text-slate-500 transition group-hover:bg-slate-50">
                                {record.submittedAt
                                  ? prettyDate(record.submittedAt)
                                  : "—"}
                              </td>
                              <td className="border-b border-slate-100 px-4 py-3 text-slate-500 transition group-hover:bg-slate-50">
                                {prettyDate(record.createdAt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>

                  {(payload.columns || []).some((column) => column.legacy) && (
                    <p className="approval-bases-legacy-note">
                      * Field comes from an earlier saved version of this
                      request type.
                    </p>
                  )}

                  <div className="approval-bases-pagination flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-slate-400">
                      Page {payload.pagination.page} of{" "}
                      {payload.pagination.pageCount} ·{" "}
                      {payload.pagination.total} total
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="btn-secondary approval-bases-page-button"
                        disabled={payload.pagination.page <= 1}
                        onClick={() =>
                          setPage((current) => Math.max(1, current - 1))
                        }
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        className="btn-secondary approval-bases-page-button"
                        disabled={
                          payload.pagination.page >=
                          payload.pagination.pageCount
                        }
                        onClick={() => setPage((current) => current + 1)}
                      >
                        Next
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="approval-bases-empty">
                  <Empty
                    title="No records found"
                    text="This request type has no approvals matching the current filters."
                  />
                </div>
              )}
              </div>
            </>
          )}
        </main>
      </div>

      {selectedRequestId && selectedRequest.isLoading && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-slate-900/20">
          <div className="rounded-2xl bg-white p-6 shadow-xl">
            <Loading />
          </div>
        </div>
      )}
      {selectedRequestId && selectedRequest.error && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-slate-900/20 p-6">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <ErrorBox error={selectedRequest.error} />
            <button
              type="button"
              className="btn-secondary mt-4"
              onClick={() => setSelectedRequestId(null)}
            >
              Close
            </button>
          </div>
        </div>
      )}
      {selectedRequest.data && (
        <RequestDetail
          item={selectedRequest.data}
          onClose={() => setSelectedRequestId(null)}
        />
      )}
      </div>
    </>
  );
}
