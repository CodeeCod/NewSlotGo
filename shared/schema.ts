import {integer,sqliteTable,text} from 'drizzle-orm/sqlite-core'
export const visits=sqliteTable('visits',{id:integer().primaryKey({autoIncrement:true}),biz:integer().notNull(),day:text().notNull(),staff:integer().notNull(),service:integer().notNull(),start:integer().notNull(),name:text().notNull(),phone:text().notNull()})
export type Visit=typeof visits.$inferSelect & {detail?:string,branch?:number,version?:number}
