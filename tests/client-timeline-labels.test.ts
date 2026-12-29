import test from 'node:test'
import assert from 'node:assert/strict'
import {clientTimelineEventName} from '../client/src/Clients'

test('client interaction timeline renders visit event names in Russian',()=>{
 assert.equal(clientTimelineEventName('visit_completed'),'Визит завершён')
 assert.equal(clientTimelineEventName('visit_arrived'),'Клиент пришёл')
})

test('client interaction timeline does not expose unknown internal event codes',()=>{
 assert.equal(clientTimelineEventName('future_internal_event'),'Событие клиента')
})
