import { type SEOHandle } from '@nasa-gcn/remix-seo'
import { useState } from 'react'
import { requireAdmin } from '#app/utils/auth.server.ts'
import { prisma } from '#app/utils/db.server.ts'
import { REAL_USER_WHERE } from '#app/utils/demo.server.ts'
import { getRelativeTime } from '#app/utils/relative-time.ts'
import { type Route } from './+types/users.ts'

export const handle: SEOHandle = {
	getSitemapEntries: () => null,
}

type UserRow = {
	id: string
	username: string
	name: string | null
	email: string
	householdName: string | null
	joined: string
	lastActive: string | null
	recipeCount: number
}

export async function loader({ request }: Route.LoaderArgs) {
	await requireAdmin(request)

	const users = await prisma.user.findMany({
		// Demo visitors and the demo template's owner aren't accounts anyone
		// signed up for.
		where: REAL_USER_WHERE,
		select: {
			id: true,
			username: true,
			name: true,
			email: true,
			createdAt: true,
			householdMembers: {
				select: {
					household: { select: { name: true } },
				},
			},
			sessions: {
				select: { updatedAt: true },
				orderBy: { updatedAt: 'desc' },
				take: 1,
			},
			_count: {
				select: { recipes: true },
			},
		},
		orderBy: { createdAt: 'asc' },
	})

	const rows: UserRow[] = users.map((user) => ({
		id: user.id,
		username: user.username,
		name: user.name,
		email: user.email,
		householdName: user.householdMembers[0]?.household.name ?? null,
		joined: user.createdAt.toISOString(),
		lastActive: user.sessions[0]?.updatedAt.toISOString() ?? null,
		recipeCount: user._count.recipes,
	}))

	return { users: rows }
}

type SortKey = keyof UserRow
type SortDir = 'asc' | 'desc'

const columns: { key: SortKey; label: string; numeric?: boolean }[] = [
	{ key: 'username', label: 'Username' },
	{ key: 'householdName', label: 'Household' },
	{ key: 'joined', label: 'Joined' },
	{ key: 'lastActive', label: 'Last Active' },
	{ key: 'recipeCount', label: 'Recipes', numeric: true },
]

function compareRows(a: UserRow, b: UserRow, key: SortKey, dir: SortDir) {
	const aVal = a[key]
	const bVal = b[key]

	// nulls always sort last
	if (aVal == null && bVal == null) return 0
	if (aVal == null) return 1
	if (bVal == null) return -1

	let cmp: number
	if (typeof aVal === 'number' && typeof bVal === 'number') {
		cmp = aVal - bVal
	} else {
		cmp = String(aVal).localeCompare(String(bVal))
	}

	return dir === 'asc' ? cmp : -cmp
}

function RelativeDate({ iso }: { iso: string | null }) {
	if (!iso) return <span className="text-muted-foreground">—</span>
	return (
		<time
			dateTime={iso}
			title={new Date(iso).toLocaleString()}
			suppressHydrationWarning
		>
			{getRelativeTime(new Date(iso))}
		</time>
	)
}

export default function UsersAdminRoute({ loaderData }: Route.ComponentProps) {
	const [sortKey, setSortKey] = useState<SortKey>('lastActive')
	const [sortDir, setSortDir] = useState<SortDir>('desc')

	function handleSort(key: SortKey) {
		if (key === sortKey) {
			setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
		} else {
			setSortKey(key)
			setSortDir('desc')
		}
	}

	const sorted = [...loaderData.users].sort((a, b) =>
		compareRows(a, b, sortKey, sortDir),
	)

	return (
		<div className="container p-4">
			<h1 className="text-xl font-semibold">User Analytics</h1>
			<p className="text-muted-foreground mt-1 text-sm">
				{loaderData.users.length} user
				{loaderData.users.length === 1 ? '' : 's'}
			</p>

			<div className="mt-4 overflow-x-auto rounded-xl border">
				<table className="w-full text-sm">
					<thead>
						<tr className="bg-muted/50 sticky top-0 border-b">
							{columns.map((col) => (
								<th
									key={col.key}
									className={`hover:bg-muted cursor-pointer px-3 py-2 text-left font-medium whitespace-nowrap select-none ${col.numeric ? 'text-right' : ''}`}
									onClick={() => handleSort(col.key)}
								>
									{col.label}
									{sortKey === col.key ? (
										<span className="ml-1">
											{sortDir === 'asc' ? '↑' : '↓'}
										</span>
									) : null}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{sorted.map((user) => (
							<tr
								key={user.id}
								className="hover:bg-muted/30 border-b last:border-b-0"
							>
								<td className="px-3 py-2">
									<div className="font-medium">{user.username}</div>
									<div className="text-muted-foreground text-xs">
										{user.email}
										{user.name ? ` · ${user.name}` : null}
									</div>
								</td>
								<td className="px-3 py-2">
									{user.householdName ?? (
										<span className="text-muted-foreground">—</span>
									)}
								</td>
								<td className="px-3 py-2 whitespace-nowrap">
									<RelativeDate iso={user.joined} />
								</td>
								<td className="px-3 py-2 whitespace-nowrap">
									<RelativeDate iso={user.lastActive} />
								</td>
								<td
									className={`px-3 py-2 text-right tabular-nums ${user.recipeCount === 0 ? 'text-muted-foreground' : ''}`}
								>
									{user.recipeCount}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	)
}
