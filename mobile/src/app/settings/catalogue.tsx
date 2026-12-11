import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Plus } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import {
  useAddAttributeValue,
  useCatalogueSettings,
  useCreateAttribute,
  useCreateBrand,
  useCreateCategory,
  useToggleAttribute,
  useToggleAttributeValue,
  useToggleBrand,
  useToggleCategory,
} from '@/features/settings/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Badge, Spinner } from '@/components/ui/overlays';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';

type Tab = 'categories' | 'brands' | 'attributes';

export default function CatalogueSettingsScreen() {
  const catalogue = useCatalogueSettings();
  const createCategory = useCreateCategory();
  const toggleCategory = useToggleCategory();
  const createBrand = useCreateBrand();
  const toggleBrand = useToggleBrand();
  const createAttribute = useCreateAttribute();
  const toggleAttribute = useToggleAttribute();
  const addAttributeValue = useAddAttributeValue();
  const toggleAttributeValue = useToggleAttributeValue();

  const [tab, setTab] = useState<Tab>('categories');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [valueFor, setValueFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = (fn: { mutate: (input: never, callbacks: { onSuccess: () => void; onError: (err: Error) => void }) => void }, input: never, reset: () => void) => {
    setError(null);
    fn.mutate(input, {
      onSuccess: () => {
        reset();
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : 'Action failed.'),
    });
  };

  if (catalogue.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Catalogue settings" />
        <Spinner />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Catalogue settings" subtitle="Categories, brands & attributes" />

      <View className="flex-row gap-2 px-4 pb-2">
        {(['categories', 'brands', 'attributes'] as Tab[]).map((entry) => (
          <Button
            key={entry}
            size="sm"
            variant={tab === entry ? 'primary' : 'outline'}
            onPress={() => {
              setTab(entry);
              setName('');
              setError(null);
            }}
          >
            {entry[0].toUpperCase() + entry.slice(1)}
          </Button>
        ))}
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        {catalogue.isError && <ErrorState error={catalogue.error} onRetry={() => catalogue.refetch()} compact />}
        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}

        {tab === 'categories' && (
          <>
            <SectionCard title="Add category">
              <Field label="Name" required>
                <Input value={name} onChangeText={setName} />
              </Field>
              <Button
                size="sm"
                icon={<Plus size={15} color="#FFFFFF" />}
                loading={createCategory.isPending}
                onPress={() =>
                  run(createCategory as never, { name: name.trim(), parentId: null, isActive: true } as never, () => setName(''))
                }
              >
                Create
              </Button>
            </SectionCard>
            <SectionCard title={`All categories (${catalogue.data?.categories.length ?? 0})`}>
              {(catalogue.data?.categories ?? []).map((category) => (
                <View key={category.id} className="flex-row items-center justify-between gap-2 rounded-xl border border-border p-3">
                  <View className="flex-1 gap-0.5">
                    <UText className="text-sm font-medium">{category.name}</UText>
                    <UText variant="caption">
                      {category._count?.products ?? 0} products
                      {category._count?.children ? ` · ${category._count.children} children` : ''}
                    </UText>
                  </View>
                  <Badge tone={category.isActive ? 'success' : 'neutral'}>{category.isActive ? 'Active' : 'Hidden'}</Badge>
                  <Button size="sm" variant="ghost" onPress={() => run(toggleCategory as never, { id: category.id, isActive: !category.isActive } as never, () => undefined)}>
                    {category.isActive ? 'Hide' : 'Show'}
                  </Button>
                </View>
              ))}
            </SectionCard>
          </>
        )}

        {tab === 'brands' && (
          <>
            <SectionCard title="Add brand">
              <Field label="Name" required>
                <Input value={name} onChangeText={setName} />
              </Field>
              <Button
                size="sm"
                icon={<Plus size={15} color="#FFFFFF" />}
                loading={createBrand.isPending}
                onPress={() => run(createBrand as never, { name: name.trim() } as never, () => setName(''))}
              >
                Create
              </Button>
            </SectionCard>
            <SectionCard title={`All brands (${catalogue.data?.brands.length ?? 0})`}>
              {(catalogue.data?.brands ?? []).map((brand) => (
                <View key={brand.id} className="flex-row items-center justify-between gap-2 rounded-xl border border-border p-3">
                  <View className="flex-1 gap-0.5">
                    <UText className="text-sm font-medium">{brand.name}</UText>
                    <UText variant="caption">{brand._count?.products ?? 0} products</UText>
                  </View>
                  <Badge tone={brand.isActive ? 'success' : 'neutral'}>{brand.isActive ? 'Active' : 'Hidden'}</Badge>
                  <Button size="sm" variant="ghost" onPress={() => run(toggleBrand as never, { id: brand.id, isActive: !brand.isActive } as never, () => undefined)}>
                    {brand.isActive ? 'Hide' : 'Show'}
                  </Button>
                </View>
              ))}
            </SectionCard>
          </>
        )}

        {tab === 'attributes' && (
          <>
            <SectionCard title="Add attribute">
              <Field label="Name (Size, Colour…)" required>
                <Input value={name} onChangeText={setName} />
              </Field>
              <Button
                size="sm"
                icon={<Plus size={15} color="#FFFFFF" />}
                loading={createAttribute.isPending}
                onPress={() => run(createAttribute as never, { name: name.trim(), values: [] } as never, () => setName(''))}
              >
                Create
              </Button>
            </SectionCard>
            {(catalogue.data?.attributes ?? []).map((attribute) => (
              <SectionCard key={attribute.id} title={attribute.name}>
                <View className="flex-row items-center justify-between gap-2">
                  <Badge tone={attribute.isActive ? 'success' : 'neutral'}>{attribute.isActive ? 'Active' : 'Hidden'}</Badge>
                  <View className="flex-row gap-2">
                    <Button size="sm" variant="ghost" onPress={() => run(toggleAttribute as never, { id: attribute.id, isActive: !attribute.isActive } as never, () => undefined)}>
                      {attribute.isActive ? 'Hide' : 'Show'}
                    </Button>
                  </View>
                </View>
                <View className="flex-row flex-wrap gap-1.5">
                  {attribute.values.map((entry) => (
                    <Pressable
                      key={entry.id}
                      onPress={() => run(toggleAttributeValue as never, { id: entry.id, isActive: !entry.isActive } as never, () => undefined)}
                      className={`rounded-full border px-2.5 py-1 ${entry.isActive ? 'border-border bg-muted' : 'border-border bg-background opacity-50'}`}
                    >
                      <UText className="text-xs">{entry.value}</UText>
                    </Pressable>
                  ))}
                </View>
                {valueFor === attribute.id ? (
                  <View className="flex-row gap-2 items-end">
                    <View className="flex-1">
                      <Field label="New value" required>
                        <Input value={value} onChangeText={setValue} />
                      </Field>
                    </View>
                    <Button
                      size="sm"
                      loading={addAttributeValue.isPending}
                      onPress={() =>
                        run(
                          addAttributeValue as never,
                          { attributeId: attribute.id, value: value.trim() } as never,
                          () => {
                            setValue('');
                            setValueFor(null);
                          },
                        )
                      }
                    >
                      Add
                    </Button>
                  </View>
                ) : (
                  <Button size="sm" variant="outline" className="self-start" onPress={() => { setValueFor(attribute.id); setValue(''); }}>
                    <Plus size={14} color="#101828" /> Add value
                  </Button>
                )}
              </SectionCard>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}
