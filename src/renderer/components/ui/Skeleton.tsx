import React from 'react';

export const ListSkeleton: React.FC<{ count?: number }> = ({ count = 6 }) => (
  <div className="divide-y divide-slate-200/70">
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="px-4 py-3.5 space-y-2.5 animate-pulse bg-white">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="h-3.5 w-14 rounded bg-slate-200/80" />
            <div className="h-3.5 w-20 rounded bg-slate-100" />
          </div>
          <div className="h-3.5 w-16 rounded bg-slate-100" />
        </div>
        <div className="h-4 w-11/12 rounded bg-slate-200/75" />
        <div className="h-3.5 w-7/12 rounded bg-slate-100" />
      </div>
    ))}
  </div>
);

export const DetailSkeleton: React.FC = () => (
  <div className="p-6 space-y-5 animate-pulse">
    <div className="space-y-2.5">
      <div className="flex gap-2">
        <div className="h-5 w-16 rounded-md bg-slate-200/80" />
        <div className="h-5 w-20 rounded-md bg-slate-100" />
      </div>
      <div className="h-6 w-4/5 rounded-lg bg-slate-200/80" />
      <div className="h-4 w-3/5 rounded bg-slate-100" />
    </div>
    <div className="h-24 rounded-xl bg-slate-100/90" />
    <div className="h-32 rounded-xl bg-slate-100/80" />
    <div className="h-48 rounded-xl bg-slate-100/70" />
  </div>
);
