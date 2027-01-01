# Console MCP: архитектурный аудит инфраструктуры развёртывания и каноничного MCP workspace

**Дата:** 2026-12-05  
**Тип:** Architecture assessment / inventory / proposed ADR  
**Статус:** аудит исходников; фактическая инвентаризация хоста не завершена; целевая архитектура предложена для согласования  
**Область:** инфраструктура семейства MCP, а не бизнес-функциональность SmartResponsor  
**Проверенная ревизия Console MCP:** `f1d9152d0ff95604303969174abb0b115f3e4035`

## 1. Executive summary

Console MCP перестал быть архитектурой «runtime + watchdog». Вокруг него возник привилегированный контур управления жизненным циклом (Deployment Control Plane), включающий сборку и опечатывание релизов, брокер, контроллер, допуск, независимые проверки, журнал транзакций, восстановление, rollback, согласованное переключение Console/Browsing и блокировки транспорта. В исходнике prepare.py перечислено 39 административных операторов, 30 из которых относятся к Browsing Pair. Это количество файлов в конкретном массиве OPERATORS, а не количество сервисов, процессов или всех инфраструктурных файлов.

Главный риск — смешение жизненного цикла продукта и жизненного цикла инфраструктуры доставки. Наличие обширного набора проверок не доказывает непрерывную доставку. Документ RELEASE-RECONCILIATION.md описывает автоматическую promotion доверенного исходного кода как предложение, а не доказанный действующий CD.

Цель предлагаемого изменения: единое каноничное пространство MCP для исходников, контрактов, транспортов, фасадов, потребителей, административных компонентов и безопасных диагностических представлений; отдельная защищённая область исполнения привилегированного кода и хранения чувствительного состояния; минимальный повторяемый deployment path; независимая диагностика, доступная даже при остановленном основном runtime. Не требуется выдавать ChatGPT произвольный root или удалять защитные механизмы.

**Вывод:** логическая принадлежность к MCP и физическое размещение root-owned production authority — разные вопросы. Вне workspace может находиться установленная копия, но не должна исчезать возможность управлять её контрактом, видеть версии, понимать состояние и получать диагностику из каноничного MCP пространства.

## 2. Методология и границы доказательств

Использованы исходники и документация smartresponsor/console-mcp на указанной ревизии, включая prepare.py, deploy.py, gates.py, release-broker documentation, watchdog.sh и systemd unit templates. Проверены наличие соответствующих инструментов MCP в доступном интерфейсе и возможность вызова read-only диагностик. В ходе аудита вызовы live Ubuntu MCP не дали результата. Поэтому ни текущая установленная версия контроллера, ни количество фактически загруженных systemd units, ни состояние live release registry не объявляются установленными фактами.

Уровни уверенности:
- **SOURCE:** обнаружено в исходнике на фиксированном SHA.
- **DOCUMENTED:** заявлено в документации; может быть историческим, планируемым или staged.
- **HOST-EVIDENCE:** отдельные команды и пути ранее наблюдались на хосте; актуальное состояние требует повторного read-only подтверждения.
- **PROPOSED:** рекомендация аудитора, не утверждённое архитектурное решение.
- **UNVERIFIED:** отсутствует достаточное live подтверждение.

Не проводились изменения runtime, прав, systemd, firewall, release policy, registry, файловых систем и рабочих деревьев. Данный документ не является разрешением на эксплуатационные операции.

## 3. Эволюция и структура архитектуры

Первоначальная модель: watchdog наблюдает Console MCP и инициирует допустимое восстановление. Текущая модель содержит дополнительные административные стадии:

```mermaid
flowchart TD
  G[GitHub / canonical source] --> C[CI and source checks]
  C --> S[Release sealer]
  S --> B[Privileged Release Broker]
  B --> P[Prepare candidate and rollback]
  P --> V[Validation and gates]
  V --> D[Deployment Controller]
  D --> R[Console and Browsing runtimes]
  D --> J[Registry, journal, checkpoints]
  J --> D
  D --> F[Ingress and maintenance coordination]
  W[Watchdog] --> R
  W -. deployment lock and journal .-> J
  O[Release observer: advisory] -. status .-> J
```

Схема показывает функциональные зависимости, а не подтверждённый порядок каждого live вызова. Broker — адаптер существующих контроллеров; recovery является режимом deploy.py, а не обязательно отдельным daemon. Watchdog и deployment должны иметь различные цели: health supervision и promotion соответственно.

README административного каталога прямо описывает контроллер как ранее host-only /opt/console-mcp-deploy, исходники которого теперь канонизированы в ops/ubuntu/deployment. Это объясняет историческое расхождение между расположением разработки и установленным административным кодом. Сам факт переноса исходников в Git не гарантирует идентичность установленной копии.

## 4. Реестр функциональных сущностей

Следующая классификация из 15 групп аналитическая, не официальный реестр сервисов.

| ID | Сущность | Реализация и расположение | Ответственность | Доказательство |
|---|---|---|---|---|
| 01 | Watchdog | ops/ubuntu/script/watchdog.sh; console-mcp-watchdog.service/.timer | Health probes, допустимое восстановление | SOURCE |
| 02 | Deployment Controller | ops/ubuntu/deployment/deploy.py; /opt/console-mcp-deploy/deploy.py | Apply, verify, recover, rollback; атомарная публикация runtime | SOURCE/HOST-EVIDENCE |
| 03 | Release Broker | release-broker.py; console-mcp-release-broker.service; /run/console-mcp-release/ | Привилегированный ограниченный RPC, авторизация и сериализация | SOURCE/DOCUMENTED |
| 04 | Release Sealer | ops/ubuntu/script/prepare-console-release.py; установленное имя release-preparer.py | Экспорт точного Git SHA, сборка, проверка, immutable artifact | SOURCE/DOCUMENTED |
| 05 | Release Preparation | prepare.py | Выбор candidate/rollback, checkpoint, конфигурация validation instances | SOURCE |
| 06 | Deployment Gates | gates.py, permissions-check.py, lease-check.mjs, diagnostic-test.ps1 | Проверка процессов, очередей, прав, identity, browser continuity | SOURCE |
| 07 | Recovery | deploy.py recover; ранее наблюдались console-mcp-deploy-recovery.service/.timer | Восстановление незавершённой транзакции | SOURCE/HOST-EVIDENCE; unit definition UNVERIFIED |
| 08 | Release Observer | release-reconcile-status.py; console-mcp-release-observer.service/.timer | Сравнение tracking ref и зарегистрированного SHA; advisory | DOCUMENTED; installation UNVERIFIED |
| 09 | Browsing Pair | 30 файлов browsing-pair-* из OPERATORS | Координированный Console/Browsing cutover, continuity, rollback | SOURCE |
| 10 | Owner / Admission | release-owner-provision.py, release-policy-cas.py, admission-lock.py и policy | Exact-SHA и phase authorization, ownership, locks | SOURCE |
| 11 | Ingress / Maintenance Fence | Python, nftables, Unix fences, root-owned markers | Временная координация доступа при переходах | SOURCE/HOST-EVIDENCE |
| 12 | Registry / Journal | registry.json, transaction.json, broker-transactions/, broker-runs/ | Durable state и evidence | DOCUMENTED |
| 13 | Release Store / Checkpoints | releases/, browsing-releases/, checkpoints/ | Immutable artifacts, защищённые snapshots и rollback | DOCUMENTED |
| 14 | Security Scanner | tool/security-scan-range.sh, tool/security-scan.ps1, CI | Gitleaks/Semgrep и security reports | SOURCE |
| 15 | CanonScanning | внешний контур canon/security/static-quality; integration in dev-console scripts | Общеплатформенное сканирование и очередь исправлений | SOURCE/DOCUMENTED; Ubuntu executable UNVERIFIED |

Registry, Journal, Store и checkpoints не являются самостоятельными программами. Gates — библиотеки и проверочные операции, а не обязательно сервис. systemd timer — планировщик, не отдельный продукт. Состав реальных служб следует устанавливать по systemd, а не по количеству файлов.

## 5. Полный перечень OPERATORS

Источник: ops/ubuntu/deployment/prepare.py. На проверенной ревизии — 39 файлов (9 базовых и 30 Browsing Pair, 76,92%). prepare.py содержит 613 строк, gates.py — 470, deploy.py — 282 по полученному представлению исходников; число строк не является метрикой сложности или стоимости.

### 5.1. Базовые (9)

| Файл | Роль по имени и контексту |
|---|---|
| deploy.py | Главный cutover/recovery entrypoint |
| prepare.py | Подготовка и validation |
| gates.py | Runtime evidence и gates |
| permissions-check.py | Проверка доступов и роли |
| lease-check.mjs | Проверка browser lease |
| diagnostic-test.ps1 | Диагностический тест |
| release-store-selector.py | Выбор защищённого release store |
| preservation-admission.py | Допуск режима preservation |
| admission-lock.py | Координация admission lock |

### 5.2. Browsing Pair: lifecycle (11)

| Файл | Функциональная область |
|---|---|
| browsing-pair-admission.py | Допуск пары и проверка артефактов |
| browsing-pair-runtime.py | Runtime plan |
| browsing-pair-cutover.py | Cutover |
| browsing-pair-live-witness.py | Live evidence |
| browsing-pair-publication.py | Публикация |
| browsing-pair-lifecycle.py | Жизненный цикл |
| browsing-pair-checkpoint.py | Защищённый checkpoint |
| browsing-pair-resume.py | Возобновление |
| browsing-pair-journal-adoption.py | Согласование журнала |
| browsing-pair-guarded-rollback.py | Защищённый rollback |
| browsing-pair-runtime-switch.py | Переключение runtime |

### 5.3. Browsing Pair: переходы и fences (10)

| Файл | Функциональная область |
|---|---|
| browsing-pair-ingress-publication.py | Публикация состояния ingress |
| browsing-pair-maintenance.py | Maintenance coordination |
| browsing-pair-replay-publication.py | Публикация replay state |
| browsing-pair-host-fence.py | Host fence |
| browsing-pair-legacy-unix-fence.py | Unix ingress fence |
| browsing-pair-startup-transition.py | Startup transition |
| browsing-pair-repo-tunnel-transition.py | Repository tunnel transition |
| browsing-pair-producer-transition.py | Producer transition |
| browsing-pair-release-fence.py | Release fence |
| browsing-pair-activation-admission.py | Activation admission |

### 5.4. Browsing Pair: host operations и evidence (9)

| Файл | Функциональная область |
|---|---|
| browsing-pair-diagnostic-receiver.py | Приём diagnostic evidence |
| browsing-pair-diagnostic-host.py | Host diagnostic adapter |
| browsing-pair-host-files.py | Host filesystem operations |
| browsing-pair-host-service.py | Host services |
| browsing-pair-guarded-host-operations.py | Guarded operations |
| browsing-pair-root-session.py | Root transaction session |
| browsing-pair-root-boundaries.py | Root boundary integration |
| browsing-pair-fixed-host.py | Fixed host adapter |
| browsing-pair-independent-witness.py | Independent evidence |

Назначения в таблицах — функциональная классификация по именам и исследованным контрактам, не доказанный полный call graph. Следующий аудит должен построить dependency graph, entrypoints, фактическую частоту вызовов, владельцев и обязательность каждого модуля. Release Broker, Sealer, Observer, security scripts, дополнительные admission helpers и тесты не включены в этот счёт.

## 6. Детальное описание основных контуров

### 6.1. Watchdog

Ubuntu watchdog — systemd oneshot service, запускаемый timer. Исходник проверяет MCP HTTP и CDP, классифицирует health, повторяет probe. Перезапуск требует opt-in; shared browser lease может отложить restart. Unit runtime также имеет systemd Restart=on-failure — это не тот же механизм, что watchdog recovery. В изученном watchdog есть зависимость от общего deployment lock и durable journal: отсутствие доверенной authority, pending/malformed transaction или несовпадающие идентичности могут отложить весь цикл, включая наблюдение. Это защищает от конфликтующего рестарта, но создаёт риск потери observability при сбое deployment. Предлагается отделить read-only health observation от mutating recovery; последняя по-прежнему должна соблюдать locks и admission. Нельзя автоматически снимать fences, обходить locks или форсировать рестарт.

### 6.2. Deployment Controller / Prepare / Gates

deploy.py — root CLI, в исходнике фиксированы paths и unit names. prepare.py подбирает rollback по реально загруженной конфигурации, создаёт checkpoints и независимые probe instances. Документация предусматривает отдельную validation кандидата и rollback с production hardening, проверкой permissions, authenticated fingerprint, native visibility и inert lease. Доказательство validation ограничено по времени (документированное окно десять минут), поэтому истечение freshness может потребовать повторения. gates.py включает authenticated RPC, catalog witness, browser process identity, queue snapshot, sandbox evidence. Queue scanner имеет лимит 200 000 записей и дедлайн 90 секунд; это ограничение функции, а не измеренный deployment duration.

### 6.3. Release Broker

Root-owned daemon с Unix socket и проверкой peer UID. Policy ограничивает разрешённые операции, SHA, source и фазовые полномочия; по умолчанию мутации выключены. Broker сохраняет durable run ID и transaction ID, сериализует вызовы и связывает фазы с candidate, rollback, generation и checkpoint. Он задуман для сокращения ручных sudo, не для предоставления произвольного shell. Раздельное root approval может оставаться необходимым для изменения политики и recovery неопределённого состояния. Установка и фактическая политика текущего daemon не подтверждены.

### 6.4. Pair lifecycle и fences

Browsing Pair связан с согласованным обновлением Console и Browsing, сохранением сессии, CDP, worker и rollback. Документация требует точных SHA обоих артефактов, manifest binding и общего lease. Ingress fence предотвращает новые конфликтующие операции в критической фазе. Маркеры состояния и firewall coordination не являются механизмом сборки. Риск архитектуры — локальная feature qualification может повлечь повторное прохождение широкого набора инфраструктурных проверок, особенно когда изменяются release contracts. Из этого не следует, что любой runtime patch обязательно должен проходить все возможные модули; необходимо доказать фактический маршрут вызовов.

### 6.5. Scanner — три разных понятия

- CanonScanning: внешний общеплатформенный контур, в changelog указан canon/security/static-quality; в Windows интеграции указан каталог .canon-scanning/state. Связанные репозитории: gating, canon, canonization, canon-release. Не найден отдельный repo с названием CanonScanning; точный owner/executable на Ubuntu ещё не установлен.
- Security scanning: Gitleaks и Semgrep через tool/security-scan-range.sh и tool/security-scan.ps1. Не следует смешивать с постоянным daemon.
- Deployment queue scanning: функция gates.py для определения активных операций, которые могут конфликтовать с cutover.

### 6.6. Observer и непрерывная доставка

release-reconcile-status.py сравнивает локальный origin/master с committed transaction. REGISTERED_CURRENT не доказывает live runtime identity. В документации timer описан как staged, наблюдательный, а promotion trust-based — как proposed. Observer не обязан и не должен самостоятельно перезапускать runtime. CD требует отдельного подтверждённого безопасного механизма продвижения и независимых receipts.

## 7. Физическое размещение: исходная модель

Обозначим MCP_ROOT как существующий общий каталог семейства MCP на Ubuntu. Конкретный machine path не должен быть универсальной архитектурной константой; это параметр provisioned installation.

| Путь | Содержимое | Назначение |
|---|---|---|
| MCP_ROOT/console-mcp/ | src/, tool/, ops/ubuntu/deployment/, ops/ubuntu/systemd/, ops/ubuntu/script/ | Каноничный Git source |
| MCP_ROOT/.worktrees/ | Изолированные Git worktrees | Mutable development/review |
| MCP_ROOT/.releases/ | Предусмотренный release view/target | Статус требует проверки; не самостоятельная authority |
| /opt/console-mcp-deploy/ | Установленные административные скрипты, state и policy | Привилегированный контур |
| /opt/console-mcp-deploy/releases/ | Legacy/защищённый physical artifact store | Runtime candidates/rollback |
| /opt/console-mcp-deploy/browsing-releases/ | Pair-bound artifacts | Browsing releases |
| /opt/console-mcp-deploy/checkpoints/ | Private checkpoints | Recovery |
| /opt/console-mcp-deploy/broker-runs/ и broker-transactions/ | Durable receipts | Transaction evidence |
| /etc/systemd/system/ | Units и drop-ins | Native service manager |
| /etc/console-mcp/ | Configuration, environment | Installed configuration |
| /var/lib/console-mcp/ | Runtime state, logs, work data | Persistent runtime |
| /run/console-mcp-release/ | Broker socket | Volatile IPC |
| /run/console-mcp-browser-leases/ | Shared browser lease state | Volatile coordination |

Документ canonical-release-store.md — target contract, не доказательство текущего мигрированного состояния. Последующие release-view documents разграничивают physical root-owned authority и read-only navigational view в MCP_ROOT/.releases. Не следует превращать второй view в независимый доверенный store.

## 8. Почему файлы оказались вне MCP workspace?

### 8.1. Разные понятия: workspace, sandbox, authority

Workspace — граница организации проекта и исходников. Sandbox — граница возможностей процесса и application API. Authority — место, откуда доверенный root исполнитель принимает код, конфигурацию и состояние. Они могут пересекаться, но не обязаны быть одним физическим каталогом.

В unit source Console MCP работает как console-mcp, NoNewPrivileges=true, ProtectSystem=strict, ProtectHome=read-only, ProtectProc=invisible, capabilities очищены. Разрешённые writable paths заданы явно. Помимо Unix прав действуют mount namespace и application-level allowed-root policy. Наличие root-owned файла внутри workspace не означает, что MCP может его читать; доступность каталога не даёт права исполнять операции с root.

### 8.2. Почему нельзя просто перенести root scripts в writable checkout

Если непривилегированный процесс может модифицировать код или заменить любой доверенный родительский каталог, root executor не должен выполнять оттуда файлы как доверенные. Root ownership отдельного leaf недостаточен: важны protected ancestors, symlinks, ACL, mounts, exact identity and hashes. Даже если файл chmod 0755 root-owned, writable parent может позволить переименование/замену пути. Поэтому installed privileged executable должен находиться в контролируемой области с защищённой цепочкой родителей или в независимо проверенном immutable mount. Разработка из Git source и установка production code должны быть разными стадиями.

Размещение /etc, /run и /var/lib также следует обычным Linux conventions: native unit loading, ephemeral sockets и durable state имеют разные lifecycle и права. Установка в эти каталоги не делает компонент самостоятельным продуктом и не отменяет его логическую принадлежность к MCP.

### 8.3. Где реальная ошибка

Изоляция права изменения оправданна. Изоляция знания об инфраструктуре — нет. ChatGPT не должен зависеть от ручного чтения root shell для ответа на вопросы о версии, статусе, ownership, blockers и допустимых действиях. При недоступности основного MCP единственный API, реализованный в этом же процессе, тоже может исчезнуть. Нужен независимый диагностический канал. Read-only view должен быть ограничен безопасными полями; raw credentials, environment, browser profiles, private checkpoint data и произвольный root filesystem не должны публиковаться.

### 8.4. Кто может что делать

| Роль | Изменение исходников | Чтение safe diagnostics | Изменение root policy | Выполнение root lifecycle |
|---|---|---|---|---|
| Workspace developer (alex) | В пределах прав | Да, через контракт | Только отдельное admin authorization | Только отдельное admin authorization |
| Console MCP service | В пределах разрешённых tools | Через безопасный API | Нет | Только запрос фиксированной операции через broker |
| ChatGPT client | Через разрешённые MCP tools | Через независимый read-only interface | Нет прямого доступа | Запросы в рамках предоставленной авторизации |
| Root-owned broker/controller | Не доверяет mutable checkout | Формирует safe receipts | В рамках отдельного утверждённого административного механизма | Да, ограниченный фиксированный lifecycle |

Это целевая семантическая модель, а не полный результат текущего ACL audit.

## 9. Каноничный MCP workspace — уточнение владельца от 2026-12-05

Самостоятельные MCP runtimes с суффиксом -mcp располагаются непосредственно в MCP_ROOT. Каталог consumer не создаётся. Фасады без собственного runtime группируются в facade/. Все функциональные каталоги именуются в единственном числе. Отдельный scanning/ и новый репозиторий Scanning не создаются: scanner, относящийся к инфраструктуре развёртывания, относится к infrastructure/. Именование -ing для scanner не утверждено.

```text
MCP_ROOT/
  console-mcp/
  browsing-mcp/
  <name>-mcp/
  facade/
  transport/
  watchdog/
  deployment/
  infrastructure/
    scanner/
    script/
    service/
    inventory/
    policy/
    diagnostic/
    documentation/
  .worktree/
  .release/
```

Это логическая целевая структура, не перечень фактически существующих каталогов. GitHub repo smartresponsor/browsing существует; его точный локальный checkout path требует проверки. <name>-mcp — обозначение самостоятельных consumers, не буквальный путь. Вложенные каталоги infrastructure/ предложены для обсуждения. Внешний CanonScanning и source CI не перемещаются автоматически; queue scanner внутри gates.py не выделяется без доказанной необходимости.

### 9.1. Ownership: одна ответственность — одно место

| Каталог | Ответственность |
|---|---|
| console-mcp/ и sibling *-mcp/ | Самостоятельный runtime, исходники, тесты |
| facade/ | Фасадные реализации без отдельного runtime |
| transport/ | Транспортные механизмы и контракты |
| watchdog/ | Health observation и разрешённое recovery |
| deployment/ | Broker, Controller, Gates, release transactions, rollback |
| infrastructure/ | Общие host-level scripts/services, scanner, provisioning, inventory, diagnostics |

Если скрипт является частью Deployment Controller, его canonical owner — deployment/, без копии в infrastructure/script/. Аналогично watchdog-specific source принадлежит watchdog/. Общий inventory ссылается на них. infrastructure/ содержит общие межкомпонентные механизмы, а не дублирующий controller.

### 9.2. Worktree и canonical checkout

Разработка infrastructure ведётся в canonical source infrastructure/ либо в Git worktree соответствующего repo. Git worktree — дополнительный checkout конкретного репозитория, а не постоянный контейнер каноничных исходников.

Рекомендуемый вариант: единый MCP_ROOT/.worktree/<repository>/<task>/ для всех MCP family repositories. Даже если infrastructure/ станет самостоятельным Git repository, ему необязательно иметь вложенный .worktree/. Альтернативный вариант — infrastructure/.worktree/ и аналогичные per-repository каталоги. Не смешивать две конвенции. Выбор общего или локального worktree ещё не утверждён. Leading dot сохранён как предлагаемая конвенция; singular naming задан владельцем.

Самостоятельный repository infrastructure не создаётся автоматически: решение о границе репозитория принимается отдельно от directory layout. Не помещать единственную canonical копию infrastructure в временный worktree.

### 9.3. Один infrastructure/, без .infrastructure/

Исходники diagnostic/inventory находятся внутри infrastructure/. Generated sanitized state может быть явно обозначенным read-only представлением, например infrastructure/inventory/runtime/ (предложенное имя), отделённым от tracked source. Не публиковать secrets и не предоставлять право модификации root state. Persistent collector state может храниться в /var/lib с отражением в inventory. Второй canonical namespace не нужен.

### 9.4. Физические исключения

Trusted installed root scripts, immutable release payloads, systemd units/drop-ins, /run sockets, /var/lib private state, root-only policy, credentials, private checkpoints, locks и kernel state могут оставаться в системных каталогах. Каждый внешний объект должен иметь canonical inventory entry: owner, source, installed path, version/hash, safe diagnostics. Root executor не должен доверять mutable checkout или заменяемому ancestor.

| Вариант | Оценка |
|---|---|
| A. Mutable source и root executable в обычном developer-owned MCP_ROOT | Не рекомендован |
| B. Canonical source и safe views в MCP_ROOT, protected installed authority в системном каталоге | Рекомендуемый ближайший путь |
| C. Protected physical subtree внутри MCP_ROOT с защищённой parent chain | Возможен после отдельной qualification |
| D. Дублирующие independent stores в MCP_ROOT и /opt | Не рекомендован |

Имена .worktrees/ и .releases/ в разделе 7 описывают исторический/source layout. Переименование в .worktree/ и .release/ требует отдельной migration task: проверить git registrations, path references, mounts, policy selectors, active/rollback identity и recovery. Никакие файлы, репозитории, units или mounts на хосте не перемещены.

## 10. Independent diagnostics — функциональный контракт

Целевой интерфейс должен сохраняться при недоступном Console MCP runtime, например через отдельный минимальный read-only management endpoint или иной независимо аутентифицированный transport. Конкретная технология подлежит проектированию; этот документ не создаёт новый сервис и не предписывает выдачу root. Можно переиспользовать существующие transports и broker там, где независимость подтверждена.

Минимальный safe response:
- schemaVersion, host/component identity, collectedAt, freshness and status;
- установленный controller version/source SHA и digest соответствующего manifest;
- перечень units с declared/installed/loaded/active distinctions, без секретов;
- active runtime identity (observed), candidate, rollback, transaction state and phase;
- blockers: code, subsystem, evidence reference, severity, retryable, owner, required next action;
- locks/fences: тип, owning transaction, age, expected disposition, без раскрытия private tokens;
- watchdog health и last observation отдельно от recovery;
- capabilities: допустимые operations, требуемая approval, статус read/write transport;
- discrepancy между Git desired, registry selected и actual runtime;
- provenance, completeness и явное UNKNOWN при недоступности данных.

Пример безопасной формы результата (иллюстративно, не live данные):

```json
{
  "schemaVersion": 1,
  "component": "deployment",
  "observedRuntimeSha": null,
  "observationState": "UNKNOWN",
  "controllerVersion": null,
  "transaction": {"state": "UNKNOWN", "phase": null},
  "blockers": [
    {"code": "LIVE_EVIDENCE_UNAVAILABLE", "retryable": true,
     "requiredAction": "collect independent read-only evidence"}
  ],
  "secretsIncluded": false
}
```

Существующие MCP read tools: read_.release.runtime.status, read_.release.transaction.status, read_.system.console.health, read_.system.console.describe, read_.runtime.watchdog.status. Проверка доступности этих вызовов не замещает независимый diagnostic path. Запрещено отдавать raw environment, токены, закрытые checkpoints, произвольные команды, arbitrary path reads или root shell. Метаданные должны быть минимально необходимыми, а действия авторизоваться отдельно.

## 11. Continuous Deployment: минимальная безопасная схема

| Стадия | Минимальный результат | Когда расширять |
|---|---|---|
| 1. Classify | Scope change, affected runtime/component, contract change | При изменении transport, privileged logic, permissions, state format |
| 2. Build/test | Exact SHA, build, relevant tests and mandatory security gates | При изменении зависимостей, auth, schema |
| 3. Seal | Immutable manifest, artifact identity, trusted provenance | При изменении artifact format/store contract |
| 4. Prepare/validate | Known good rollback, active identity, scope-appropriate admission | При изменении browser continuity, paired contract, controller |
| 5. Activate/verify | Serialized cutover, authenticated smoke, live SHA | При изменении deployment mechanics — отдельная qualification |
| 6. Commit/rollback | Durable terminal receipt, bounded rollback, health restored | Неопределённый исход -> review-required |

Рекомендация: release controller должен иметь независимую версию и compatibility contract с runtime. Runtime-only change не должен автоматически требовать обновления root controller или повторного тестирования неизменённого controller code; обязательные live safety checks должны сохраняться, а доказательство повторного использования проверок должно быть формализовано. Никаких обходов текущих gates до утверждённого изменения policy. Не следует объявлять автоматический rollback гарантированным до live validation.

Разделить метрики:
- lead time commit-to-running-runtime;
- deployment success rate и rollback rate;
- длительность каждого gate, число повторов и причины отказов;
- time to restore runtime и отдельно control-plane recovery;
- доля изменений, требующих operator sudo;
- доля runtime-only changes, затронувших controller;
- время до actionable diagnostic evidence.

Значения метрик не измерены в данном аудите; числовые SLO требуют baseline.

## 12. Приоритеты remediation

| Приоритет | Deliverable | Критерий принятия |
|---|---|---|
| P0 | Live infrastructure inventory | Все units, executables, manifests, state, owners, paths и actual versions классифицированы; unknown обозначены |
| P0 | Independent read-only diagnostics | Доступно наблюдение даже при stopped/failed main runtime; никаких secret disclosures |
| P0 | Canonical MCP workspace map | Все MCP-family components и внешние installed authorities отражены без дублирования source of truth |
| P0 | Separate runtime/controller version lifecycle | Документирован compatibility matrix и различие patch classes |
| P0 | Штатный deploy через ограниченный broker | Не требуется произвольный sudo в штатном пути при действующей авторизации; emergency admin review сохраняется |
| P1 | Watchdog observation vs recovery | Read-only health не зависит от возможности мутации; recovery respects transaction lock |
| P1 | Gate dependency/cost audit | Call graph, timings, причины отказа, required vs conditional contracts |
| P1 | Minimal deployment path | Пройден безопасный runtime-only release с verified rollback и live identity |
| P2 | Консолидация модулей / repos | Только после доказательства дублирования и оценки миграционных рисков |

Рекомендуемый порядок: сначала read-only inventory и visibility, затем decision records, затем небольшие изменения с rollback. Не переносить root authority, не удалять journals, не менять nftables, locks или permissions в рамках аудита. Каждая миграция должна отдельно проверять backup, compatibility, ownership, active/rollback identity и восстановление.

## 13. Live inventory checklist (не выполнено)

| Объект | Что проверять | Безопасный результат |
|---|---|---|
| systemd | list unit files, loaded units, timers, sockets, drop-ins, effective service identity | Имена, состояния, source fragment metadata; не raw env |
| Installed operators | file list, owner, mode, type, hashes, symlink/ancestor status | Сверка с exact reviewed source |
| Process identity | PID, UID, start time, executable version | Без process environment values |
| Release stores | actual mounts, source/target identity, selected manifests | Active/candidate/rollback SHA + verified status |
| Registry / journal | schema, generation, phase, state, last transition | Sanitized projection, не private checkpoint dump |
| Locks and fences | ownership, correlation, age, active transaction | Read-only disposition and required review |
| Broker | unit, socket health, protocol/version, allowed operations | No arbitrary command execution |
| Watchdog | timer, last run, health, recovery opt-in, deferral reason | Separate observations vs mutations |
| Scanners | CanonScanning executable/owner, schedules, queues, CI configuration | Distinguish source CI vs deployment gate |
| Transport/facade/consumer inventory | repository, service/worker, route, owner, access contract | Topology across MCP family |
| Recovery path | independent status when main runtime unavailable | Proven independent channel without privilege escalation |

Live inspection must be approved and read-only, with least privilege and no disclosure of secrets. A missing diagnostic response is not proof of absent unit or permission issue. Record evidence separately from assumptions; reconcile source versus installed drift.

## 14. Open decisions and proposed ADRs

- ADR-A: MCP_ROOT is canonical logical namespace; independent *-mcp runtimes are siblings of console-mcp; singular facade, transport, watchdog, deployment, infrastructure, worktree and release; no consumer/ or scanning/ grouping, no duplicate .infrastructure/. Global vs per-repository worktree placement remains open. External installation requires explicit ownership and inventory.
- ADR-B: root deployment authority remains protected and is not executable from mutable source checkout.
- ADR-C: every infrastructure component exposes safe, versioned, independent observability; main runtime is not a single point of failure for management status.
- ADR-D: runtime lifecycle and control-plane lifecycle are independently versioned; conditional checks follow reviewed scope/compatibility contracts.
- ADR-E: no new standalone repo or root service without demonstrated need, owner, install lifecycle, documented access contract and cost/benefit.
- ADR-F: watchdog health observation is independent of permission to mutate runtime.

All ADRs above are proposals, not approved policy. Their adoption requires reviewing actual topology and preserving existing trust boundaries. Specific names, packaging, API shape and physical migration are deliberately not finalized.

## 15. Source register (pinned)

All Console MCP links below point to the audited revision, not necessarily latest master or installed host version.

- [Protected Ubuntu release controller README](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/deployment/README.md)
- [Release Broker documentation](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/deployment/RELEASE-BROKER.md)
- [Release reconciliation / staged CD](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/deployment/RELEASE-RECONCILIATION.md)
- [prepare.py and OPERATORS](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/deployment/prepare.py)
- [deploy.py](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/deployment/deploy.py)
- [gates.py](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/deployment/gates.py)
- [Release sealer](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/script/prepare-console-release.py)
- [Watchdog](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/script/watchdog.sh)
- [Console MCP systemd unit](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/systemd/console-mcp.service)
- [Watchdog systemd unit](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/systemd/console-mcp-watchdog.service)
- [Broker systemd unit](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/ops/ubuntu/systemd/console-mcp-release-broker.service)
- [Canonical release storage](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/docs/canonical-release-store.md)
- [Secure release view](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/docs/release-storage-stage3c-secure-view.md)
- [Shared screenshot browser admission](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/docs/chat-prompt-screenshot-admission.md)
- [Ingress admission](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/src/service/runtime-tool-ingress.ts)
- [Release Broker MCP tools](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/src/tool/release-broker.ts)
- [Security scanner range](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/tool/security-scan-range.sh)
- [Security scanner PowerShell](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/tool/security-scan.ps1)
- [Changelog / CanonScanning](https://github.com/smartresponsor/console-mcp/blob/f1d9152d0ff95604303969174abb0b115f3e4035/CMCP_CHANGELOG.md)
- [Gating](https://github.com/smartresponsor/gating), [Canon](https://github.com/smartresponsor/canon), [Canonization](https://github.com/smartresponsor/canonization), [Canon-release](https://github.com/smartresponsor/canon-release).

## 16. Conclusion

Инфраструктура должна обслуживать продукт. Контроль допуска и привилегий — необходимый инженерный механизм, но он должен быть наблюдаемым, пропорциональным изменению, версионируемым и управляемым через понятный контракт. Общий MCP_ROOT должен стать каноничной логической точкой входа ко всему семейству MCP, включая deployment, watchdog, transports, facades и consumers. Root-owned installed authority может оставаться физически отдельно при явном отображении в inventory и доступности безопасной диагностики. Цель — не убрать security boundary, а убрать архитектурную непрозрачность и зависимость штатного обновления от ручных административных действий.

**Статус:** исходники исследованы; live host inventory и реальная topology всех MCP consumers/facades остаются открытыми. Документ не подтверждает фактическую установку всех перечисленных компонентов и не меняет production.
