import { useRef, useState } from 'react'
import Taro, { useReachBottom, useRouter } from '@tarojs/taro'
import { Button as NativeButton, Input, Text, Textarea, View } from '@tarojs/components'
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type {
  PropertyGrantCreate,
  PropertyGrantRead,
  PropertyTargetRead,
  ResponseModelOperationIntentRead,
  ResponseModelPageResultPropertyGrantRead,
  ResponseModelPropertyGrantRead,
  ResponseModelPropertyOverviewRead,
  ResponseModelPropertyTargetRead,
} from '@pinjie/api-client'
import { AuthGate } from '@/components/AuthGate'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { QueryState } from '@/components/QueryState'
import { ApiError } from '@/lib/api'
import { privateRequest, sessionScope, useSession } from '@/lib/session'
import { modalColors } from '@/styles/colors'
import {
  QUICK_NOTE_PRESETS,
  QUICK_POINTS_PRESETS,
  formatPointsDisplay,
  formatPropertyDateTime,
  isCompletePropertyPhone,
  maskE164Phone,
  normalizePropertyPhone,
  propertyPendingKey,
  tryReadPropertyPending,
} from './property-pending'
import './merchant-workbench.scss'
import './property-workbench.scss'

type ActiveTab = 'grant' | 'records'
type DateRange = 'all' | 'today' | '7d' | 'month'

const MAX_POINTS_BIGINT = 9223372036854775807n

const dateRangeOptions: Array<{ value: DateRange; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: 'month', label: '本月' },
]

function parseDateRange(raw?: string): DateRange {
  if (raw === 'today' || raw === '7d' || raw === 'month') return raw
  return 'all'
}

/** 校验正整数积分并安全计算发放后预估可用积分（使用 BigInt 防溢出）。 */
function computeProjectedPoints(availablePoints: number | null | undefined, grantPoints: string): string | null {
  if (availablePoints === null || availablePoints === undefined) return null
  if (!/^[1-9][0-9]{0,18}$/.test(grantPoints)) return null
  const delta = BigInt(grantPoints)
  if (delta > MAX_POINTS_BIGINT) return null
  return (BigInt(availablePoints) + delta).toString()
}

function Content() {
  const session = useSession()
  const params = useRouter().params
  const storageKey = propertyPendingKey(session.user?.id)
  const [loaded] = useState(() => tryReadPropertyPending(session.user?.id))
  const [pending, setPending] = useState<PropertyGrantCreate | null>(loaded.value)

  const initialTab: ActiveTab = params.tab === 'records' ? 'records' : 'grant'
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialTab)
  const [phone, setPhone] = useState('')
  const [points, setPoints] = useState('')
  const [note, setNote] = useState('')
  const [target, setTarget] = useState<PropertyTargetRead>()
  const [targetPhone, setTargetPhone] = useState('')
  const [lastGranted, setLastGranted] = useState<{
    displayName: string
    phoneMasked: string
    points: string
    note: string
    createdAt: string
  } | null>(null)

  const [dateRange, setDateRange] = useState<DateRange>(() => parseDateRange(params.range))
  const [phoneSearchDraft, setPhoneSearchDraft] = useState('')
  const [phoneSearch, setPhoneSearch] = useState('')
  const [searchValidationError, setSearchValidationError] = useState('')
  const lock = useRef(false)

  const overview = useQuery({
    queryKey: ['private', 'property-overview', session.epoch],
    gcTime: 0,
    queryFn: ({ signal }) => privateRequest<ResponseModelPropertyOverviewRead>('/property/overview', { signal }),
  })

  const records = useInfiniteQuery({
    queryKey: ['private', 'property-grants', session.epoch, dateRange, phoneSearch],
    enabled: activeTab === 'records',
    gcTime: 0,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => {
      const phoneParam = phoneSearch ? `&phone=${encodeURIComponent(phoneSearch)}` : ''
      return privateRequest<ResponseModelPageResultPropertyGrantRead>(
        `/property/points/grants?page=${pageParam}&page_size=10&date_range=${encodeURIComponent(dateRange)}${phoneParam}`,
        { signal },
      )
    },
    getNextPageParam: (lastPage) => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  useReachBottom(() => {
    if (activeTab === 'records' && records.hasNextPage && !records.isFetchingNextPage) {
      void records.fetchNextPage()
    }
  })

  const lookup = useMutation({
    mutationFn: async () => {
      const normalized = normalizePropertyPhone(phone)
      if (!isCompletePropertyPhone(normalized)) {
        throw new Error('请输入完整的 11 位手机号或国际格式手机号')
      }
      const result = await privateRequest<ResponseModelPropertyTargetRead>('/property/points/lookup-user', {
        method: 'POST',
        data: { phone_e164: normalized },
      })
      if (session.epoch !== sessionScope()) return
      setTarget(result)
      setTargetPhone(normalized)
      setLastGranted(null)
    },
  })

  const grant = useMutation({
    mutationFn: async (findOnly: boolean) => {
      if (lock.current || session.epoch !== sessionScope()) return
      lock.current = true
      try {
        let payload = pending
        const targetName = target?.display_name || '微信商城用户'
        const targetMasked = target?.phone_masked || (payload ? maskE164Phone(payload.phone_e164) : '')
        if (!payload) {
          if (
            !target
            || normalizePropertyPhone(phone) !== targetPhone
            || target.available_points === null
            || target.available_points === undefined
            || !/^[1-9][0-9]{0,18}$/.test(points)
            || BigInt(points) > MAX_POINTS_BIGINT
          ) {
            throw new Error('请先查询有效会员并填写合法的正整数积分')
          }
          const noteSummary = note.trim() ? `；说明：${note.trim()}` : ''
          const answer = await Taro.showModal({
            ...modalColors,
            title: '确认发放积分',
            content: `向 ${targetName}（${target.phone_masked}）发放 ${formatPointsDisplay(points)} 积分${noteSummary}？授予积分不参与会员升级，提交后不可在小程序撤回。`,
          })
          if (!answer.confirm || session.epoch !== sessionScope()) return
          const intent = await privateRequest<ResponseModelOperationIntentRead>('/checkout/intent')
          if (session.epoch !== sessionScope()) return
          payload = {
            request_id: intent.request_id,
            user_id: target.id,
            phone_e164: targetPhone,
            phone_verified_at: target.phone_verified_at,
            points,
            note: note.trim(),
          }
          Taro.setStorageSync(storageKey, payload)
          setPending(payload)
        }
        const result = findOnly
          ? await privateRequest<ResponseModelPropertyGrantRead>(`/property/points/grants/by-request/${payload.request_id}`)
          : await privateRequest<ResponseModelPropertyGrantRead>('/property/points/grants', { method: 'POST', data: payload })
        if (session.epoch !== sessionScope()) return
        Taro.removeStorageSync(storageKey)
        setPending(null)
        setTarget(undefined)
        setTargetPhone('')
        setPhone('')
        setPoints('')
        setNote('')
        setLastGranted({
          displayName: result.target_display_name || targetName,
          phoneMasked: result.target_phone_masked || targetMasked,
          points: result.points,
          note: result.note,
          createdAt: result.created_at,
        })
        void overview.refetch()
        if (activeTab === 'records') void records.refetch()
        await Taro.showToast({ title: '积分发放成功', icon: 'success' })
      } catch (error) {
        if (!findOnly && session.epoch === sessionScope() && error instanceof ApiError && (error.status === 422 || error.code === 'PHONE_BINDING_CONFLICT')) {
          Taro.removeStorageSync(storageKey)
          setPending(null)
          setTarget(undefined)
        }
        throw error
      } finally {
        lock.current = false
      }
    },
  })

  function handleResetTarget() {
    setTarget(undefined)
    setTargetPhone('')
    setPhone('')
    setPoints('')
    setNote('')
    lookup.reset()
    grant.reset()
  }

  function handleRecordPhoneSearch() {
    const trimmed = phoneSearchDraft.trim()
    if (!trimmed) {
      setSearchValidationError('')
      setPhoneSearch('')
      return
    }
    if (!isCompletePropertyPhone(trimmed)) {
      setSearchValidationError('请输入完整的 11 位手机号或国际格式手机号进行精确反查')
      return
    }
    setSearchValidationError('')
    setPhoneSearch(normalizePropertyPhone(trimmed))
  }

  const operatorDisabled = overview.data?.is_active === false
  const busy = lookup.isPending || grant.isPending
  const phoneReady = isCompletePropertyPhone(phone)
  const accountReady = target ? target.available_points !== null && target.available_points !== undefined : false
  const validPoints = /^[1-9][0-9]{0,18}$/.test(points) && BigInt(points) <= MAX_POINTS_BIGINT
  const projectedPoints = target ? computeProjectedPoints(target.available_points, points) : null
  const inStepTwo = activeTab === 'grant' && !pending && !!target
  const canSubmitGrant = !operatorDisabled && !busy && accountReady && validPoints
  const recordItems: PropertyGrantRead[] = records.data?.pages.flatMap((page) => page.items) ?? []
  const totalRecords = records.data?.pages[0]?.total ?? 0

  if (loaded.error) return <QueryState title='发放记录需核对' detail={loaded.error} />

  return (
    <View className={`pw-page${inStepTwo ? ' pw-page--with-footer' : ''}`}>
      <View className='pw-tabs'>
        <View
          className={`pw-tab${activeTab === 'grant' ? ' pw-tab--active' : ''}`}
          onClick={() => setActiveTab('grant')}
        >
          发放积分
        </View>
        <View
          className={`pw-tab${activeTab === 'records' ? ' pw-tab--active' : ''}`}
          onClick={() => setActiveTab('records')}
        >
          发放记录（{overview.data ? overview.data.total_grant_count : 0}）
        </View>
      </View>

      {activeTab === 'grant' && (
        <>
          {!pending && !(lastGranted && !target) && (
            <View className='pw-stepper'>
              <View className='pw-step'>
                <View className='pw-step-dot pw-step-dot--active'>
                  {target ? <Icon name='Check' size={22} /> : <Text>1</Text>}
                </View>
                <Text className='pw-step-label pw-step-label--active'>查询会员</Text>
              </View>
              <View className={`pw-step-line${target ? ' pw-step-line--active' : ''}`} />
              <View className='pw-step'>
                <View className={`pw-step-dot${target ? ' pw-step-dot--active' : ''}`}>
                  <Text>2</Text>
                </View>
                <Text className={`pw-step-label${target ? ' pw-step-label--active' : ''}`}>发放积分</Text>
              </View>
            </View>
          )}

          {operatorDisabled && (
            <View className='pw-card'>
              <View className='property-wb-alert' style={{ marginTop: 0 }}>
                当前物业授权已停用，暂停查询会员与发放积分。您仍可切换至“发放记录”查看历史发分台账，或核对既有待确认请求结果。
              </View>
              <View style={{ marginTop: '20rpx' }}>
                <Button block fill='outline' onClick={() => setActiveTab('records')}>查看历史发放记录</Button>
              </View>
            </View>
          )}

          {(lookup.error || grant.error) && (
            <QueryState title='发分操作未完成，请核对提示' error={lookup.error ?? grant.error} />
          )}

          {pending ? (
            <View className='pw-pending-card'>
              <View className='pw-pending-title'>存在未确认的发放请求</View>
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>原请求号</Text>
                <Text className='mw-kv-value'>{pending.request_id}</Text>
              </View>
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>目标手机</Text>
                <Text className='mw-kv-value'>{maskE164Phone(pending.phone_e164)}</Text>
              </View>
              <View className='mw-kv-row'>
                <Text className='mw-kv-label'>发放积分</Text>
                <Text className='mw-kv-value'>{formatPointsDisplay(pending.points)} 分</Text>
              </View>
              {pending.note && (
                <View className='mw-kv-row'>
                  <Text className='mw-kv-label'>发放说明</Text>
                  <Text className='mw-kv-value'>{pending.note}</Text>
                </View>
              )}
              <View className='pw-field-hint'>
                上次提交结果未确认，请先查询原请求结果；禁止跳过本记录重新发起新请求。
              </View>
              <View style={{ marginTop: '20rpx', display: 'flex', flexDirection: 'column', gap: '16rpx' }}>
                <Button block fill='outline' disabled={busy} loading={grant.isPending} onClick={() => grant.mutate(true)}>
                  查询原请求结果
                </Button>
                {!operatorDisabled && (
                  <Button block type='primary' disabled={busy} loading={grant.isPending} onClick={() => grant.mutate(false)}>
                    使用原请求恢复发放
                  </Button>
                )}
              </View>
            </View>
          ) : lastGranted && !target ? (
            <>
              <View className='pw-success-card'>
                <View className='pw-success-badge'>
                  <Icon name='Check' size={56} />
                </View>
                <View className='pw-success-heading'>积分发放成功</View>
                <View className='pw-success-amount'>
                  <Text className='pw-success-plus'>+</Text>
                  <Text className='pw-success-num'>{formatPointsDisplay(lastGranted.points)}</Text>
                  <Text className='pw-success-unit'>积分</Text>
                </View>
                <View className='pw-success-sub'>已发放给 {lastGranted.displayName}</View>

                <View className='pw-success-rows'>
                  <View className='pw-success-row'>
                    <Text className='pw-success-row-label'>发放对象</Text>
                    <Text className='pw-success-row-val'>
                      {lastGranted.displayName}（{lastGranted.phoneMasked}）
                    </Text>
                  </View>
                  <View className='pw-success-row'>
                    <Text className='pw-success-row-label'>发放说明</Text>
                    <Text className='pw-success-row-val'>{lastGranted.note || '无备注'}</Text>
                  </View>
                  <View className='pw-success-row'>
                    <Text className='pw-success-row-label'>发放时间</Text>
                    <Text className='pw-success-row-val pw-success-row-val--num'>
                      {formatPropertyDateTime(lastGranted.createdAt)}
                    </Text>
                  </View>
                </View>
              </View>

              <View className='pw-rule-tip pw-success-tip'>
                <Icon className='pw-rule-tip-icon' name='Tips' size={28} />
                <Text className='pw-rule-tip-text'>
                  实际到账如有欠款抵扣，以用户积分流水为准；授予积分不参与会员升级。
                </Text>
              </View>

              <View className='pw-success-actions'>
                <NativeButton
                  className={`pw-submit-btn${operatorDisabled || busy ? ' pw-submit-btn--disabled' : ''}`}
                  disabled={operatorDisabled || busy}
                  onClick={() => {
                    setLastGranted(null)
                    handleResetTarget()
                  }}
                >
                  <Icon name='Plus' size={30} />
                  <Text>继续给下一位发分</Text>
                </NativeButton>
                <NativeButton
                  className='pw-outline-pill-btn'
                  onClick={() => {
                    setLastGranted(null)
                    setActiveTab('records')
                  }}
                >
                  <Icon name='Order' size={30} />
                  <Text>查看发放记录</Text>
                </NativeButton>
              </View>
            </>
          ) : !target ? (
            <View className='pw-card'>
              <View className='pw-card-head'>
                <Text className='pw-card-title'>按手机号查会员并发分</Text>
                <View className='pw-info-badge'>不限额度</View>
              </View>
              <View className='pw-rule-tip'>
                <Icon className='pw-rule-tip-icon' name='Tips' size={28} />
                <Text className='pw-rule-tip-text'>
                  仅向有效已注册并绑定手机号的会员正向发放积分，授予积分不参与会员升级。
                </Text>
              </View>

              <View className='pw-field-label'>会员手机号</View>
              <View className={`pw-phone-input-wrap${operatorDisabled ? ' pw-phone-input-wrap--disabled' : ''}`}>
                <Input
                  className='pw-phone-input'
                  placeholderClass='input-placeholder'
                  type='text'
                  value={phone}
                  disabled={operatorDisabled || busy}
                  maxlength={16}
                  placeholder='请输入 11 位会员手机号'
                  confirmType='search'
                  onInput={(event) => {
                    setPhone(event.detail.value)
                    lookup.reset()
                  }}
                  onConfirm={() => {
                    if (!operatorDisabled && !busy && phoneReady) lookup.mutate()
                  }}
                />
                {phone && !busy && !operatorDisabled && (
                  <Text
                    className='pw-clear-link'
                    onClick={() => {
                      setPhone('')
                      lookup.reset()
                    }}
                  >
                    清空
                  </Text>
                )}
              </View>
              <View className='pw-field-hint'>输入完整手机号后，才能查询并发放</View>

              <NativeButton
                className={`pw-lookup-btn${!operatorDisabled && phoneReady && !busy ? ' pw-lookup-btn--ready' : ''}`}
                disabled={operatorDisabled || busy || !phoneReady}
                onClick={() => lookup.mutate()}
              >
                <Icon name='Search' size={32} />
                <Text>{lookup.isPending ? '正在查询会员...' : '查询会员'}</Text>
              </NativeButton>
            </View>
          ) : (
            <>
              <View className='pw-card'>
                <View className='pw-field-label' style={{ marginTop: 0 }}>会员手机号</View>
                <View className='pw-locked-row'>
                  <View className='pw-locked-phone'>{target.phone_masked}</View>
                  <NativeButton
                    className='pw-change-btn'
                    disabled={busy}
                    onClick={handleResetTarget}
                  >
                    更换
                  </NativeButton>
                </View>

                <View className='pw-member-box'>
                  <View className='pw-member-top'>
                    <View className='pw-member-avatar'>
                      <Icon name='User' size={42} />
                    </View>
                    <View className='pw-member-meta'>
                      <View className='pw-target-name'>{target.display_name || '微信商城用户'}</View>
                      <View className='pw-target-phone'>脱敏手机号 {target.phone_masked}</View>
                    </View>
                    <View className='property-wb-badge property-wb-badge--success'>已绑定手机</View>
                  </View>

                  <View className='pw-member-balance'>
                    <Text className='pw-target-balance-label'>当前可用积分</Text>
                    {accountReady ? (
                      <Text className='pw-target-balance-val'>
                        {formatPointsDisplay(target.available_points)} 积分
                      </Text>
                    ) : (
                      <Text className='property-wb-badge property-wb-badge--warning'>账户待初始化</Text>
                    )}
                  </View>
                </View>

                {!accountReady && (
                  <View className='property-wb-alert' role='alert'>
                    该会员积分账户尚未初始化，暂不可直接发放积分，请提醒对方重新登录小程序或联系平台核实。
                  </View>
                )}
              </View>

              <View className='pw-card'>
                <View className='pw-field-label' style={{ marginTop: 0 }}>发放积分（正整数）</View>
                <View className={`pw-points-input-wrap${operatorDisabled || !accountReady ? ' pw-points-input-wrap--disabled' : ''}`}>
                  <Input
                    className='pw-points-input'
                    placeholderClass='input-placeholder'
                    type='number'
                    maxlength={19}
                    value={points}
                    disabled={operatorDisabled || busy || !accountReady}
                    placeholder='请输入正整数'
                    onInput={(event) => setPoints(event.detail.value.replace(/[^0-9]/g, ''))}
                  />
                  <Text className='pw-points-unit'>积分</Text>
                </View>

                <View className='pw-preset-grid'>
                  {QUICK_POINTS_PRESETS.map((preset) => (
                    <View
                      key={preset}
                      className={`pw-preset-btn${points === preset ? ' pw-preset-btn--active' : ''}`}
                      onClick={() => {
                        if (!operatorDisabled && !busy && accountReady) setPoints(preset)
                      }}
                    >
                      +{preset}
                    </View>
                  ))}
                </View>

                {projectedPoints && (
                  <View className='pw-projected-row'>
                    <Text>发放后该会员积分 </Text>
                    <Text className='pw-projected-val'>{formatPointsDisplay(projectedPoints)}</Text>
                  </View>
                )}

                <View className='pw-section-divider' />

                <View className='pw-note-head'>
                  <Text className='pw-field-label' style={{ marginTop: 0 }}>发放说明（选填）</Text>
                  <Text className='pw-note-counter'>{note.length} / 200</Text>
                </View>
                <Textarea
                  className='pw-note-textarea'
                  placeholderClass='input-placeholder'
                  maxlength={200}
                  value={note}
                  disabled={operatorDisabled || busy || !accountReady}
                  placeholder='输入发放原因，或点选下方常用备注'
                  onInput={(event) => setNote(event.detail.value)}
                />
                <View className='pw-note-chips'>
                  {QUICK_NOTE_PRESETS.map((preset) => (
                    <View
                      key={preset}
                      className={`pw-note-chip${note === preset ? ' pw-note-chip--active' : ''}`}
                      onClick={() => {
                        if (!operatorDisabled && !busy && accountReady) setNote(preset)
                      }}
                    >
                      {preset}
                    </View>
                  ))}
                </View>
              </View>

              <View className='pw-footer-bar'>
                <NativeButton
                  className={`pw-submit-btn${canSubmitGrant ? '' : ' pw-submit-btn--disabled'}`}
                  disabled={!canSubmitGrant}
                  onClick={() => grant.mutate(false)}
                >
                  <Icon name='Star' size={34} />
                  <Text>
                    {grant.isPending
                      ? '正在提交发放...'
                      : validPoints
                        ? `确认发放 ${formatPointsDisplay(points)} 积分`
                        : '确认发放积分'}
                  </Text>
                </NativeButton>
              </View>
            </>
          )}
        </>
      )}

      {activeTab === 'records' && (
        <>
          {overview.data && (
            <View className='pw-stats-card'>
              <View className='pw-stat-col'>
                <Text className='pw-stat-label'>今日发放</Text>
                <View className='pw-stat-points'>
                  <Text className='pw-stat-num'>{formatPointsDisplay(overview.data.today_grant_points)}</Text>
                  <Text className='pw-stat-unit'>分</Text>
                </View>
                <Text className='pw-stat-count'>{overview.data.today_grant_count} 笔</Text>
              </View>
              <View className='pw-stat-col pw-stat-col--divider'>
                <Text className='pw-stat-label'>本月发放</Text>
                <View className='pw-stat-points'>
                  <Text className='pw-stat-num'>{formatPointsDisplay(overview.data.month_grant_points)}</Text>
                  <Text className='pw-stat-unit'>分</Text>
                </View>
                <Text className='pw-stat-count'>{overview.data.month_grant_count} 笔</Text>
              </View>
              <View className='pw-stat-col pw-stat-col--divider'>
                <Text className='pw-stat-label'>累计发放</Text>
                <View className='pw-stat-points'>
                  <Text className='pw-stat-num'>{formatPointsDisplay(overview.data.total_grant_points)}</Text>
                  <Text className='pw-stat-unit'>分</Text>
                </View>
                <Text className='pw-stat-count'>{overview.data.total_grant_count} 笔</Text>
              </View>
            </View>
          )}

          {overview.isError && (
            <QueryState
              title='发分统计读取失败'
              error={overview.error}
              retry={() => { void overview.refetch() }}
            />
          )}

          <View className='pw-filter-row'>
            {dateRangeOptions.map((item) => (
              <View
                key={item.value}
                className={`pw-filter-chip${dateRange === item.value ? ' pw-filter-chip--active' : ''}`}
                onClick={() => setDateRange(item.value)}
              >
                {item.label}
              </View>
            ))}
          </View>

          <View className='pw-search-bar'>
            <Icon className='pw-search-icon' name='Search' size={28} />
            <Input
              className='pw-search-input'
              placeholderClass='input-placeholder'
              value={phoneSearchDraft}
              maxlength={16}
              placeholder='输入 11 位手机号，精确反查'
              confirmType='search'
              onInput={(event) => {
                setPhoneSearchDraft(event.detail.value)
                if (searchValidationError) setSearchValidationError('')
              }}
              onConfirm={handleRecordPhoneSearch}
            />
            {(phoneSearch || phoneSearchDraft) && (
              <Text
                className='pw-search-clear'
                onClick={() => {
                  setPhoneSearchDraft('')
                  setPhoneSearch('')
                  setSearchValidationError('')
                }}
              >
                清除
              </Text>
            )}
            <Text className='pw-search-btn' onClick={handleRecordPhoneSearch}>
              查询
            </Text>
          </View>

          {searchValidationError && (
            <View className='property-wb-alert' style={{ marginTop: 0, marginBottom: '20rpx' }} role='alert'>
              {searchValidationError}
            </View>
          )}

          {records.isPending && <QueryState title='正在读取发放记录' />}
          {records.isError && (
            <QueryState
              title='发放记录读取失败'
              error={records.error}
              retry={() => { void records.refetch() }}
            />
          )}
          {records.data && !records.isError && (
            <>
              <View className='pw-records-total'>
                当前条件共 {totalRecords} 笔本人发放记录
              </View>
              {recordItems.length === 0 && <QueryState title='当前条件下暂无发放记录' />}
              {recordItems.map((row) => {
                const noteText = row.note.trim()
                return (
                  <View className='pw-record-card' key={row.id}>
                    <View className='pw-record-head'>
                      <View className='pw-record-user'>
                        <View className='pw-record-name'>
                          {row.target_display_name || '微信商城用户'}
                        </View>
                        <View className='pw-record-phone'>
                          {row.target_phone_masked || `会员标识 ${row.user_id.slice(0, 8)}`}
                        </View>
                      </View>
                      <View className='pw-record-points'>
                        <Text className='pw-record-points-num'>+{formatPointsDisplay(row.points)}</Text>
                        <Text className='pw-record-points-unit'>分</Text>
                      </View>
                    </View>
                    <View className='pw-record-body'>
                      {noteText && (
                        <View className='pw-record-row'>
                          <Text className='pw-record-label'>发放说明</Text>
                          <Text className='pw-record-val'>{noteText}</Text>
                        </View>
                      )}
                      <View className='pw-record-row'>
                        <Text className='pw-record-label'>发放时间</Text>
                        <Text className='pw-record-val pw-record-val--num'>
                          {formatPropertyDateTime(row.created_at)}
                        </Text>
                      </View>
                    </View>
                  </View>
                )
              })}

              {records.hasNextPage && (
                <View className='mw-load-more'>
                  <Button
                    fill='outline'
                    loading={records.isFetchingNextPage}
                    onClick={() => { void records.fetchNextPage() }}
                  >
                    加载更多发放记录
                  </Button>
                </View>
              )}
              {!records.hasNextPage && recordItems.length > 0 && (
                <View className='mw-load-more'>已显示全部发放记录</View>
              )}
            </>
          )}
        </>
      )}
    </View>
  )
}

export function PropertyPointsPage() {
  const session = useSession()
  return (
    <AuthGate>
      <Content key={session.epoch} />
    </AuthGate>
  )
}
